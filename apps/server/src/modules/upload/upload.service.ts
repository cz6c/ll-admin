import { Injectable, Inject, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { ResultData } from "@/common/utils/result";
import { SysUploadEntity } from "./entities/upload.entity";
import { ChunkFileDto, ChunkMergeFileDto } from "./dto/index";
import { generateUUID } from "@llcz/common";
import * as fs from "fs";
import * as path from "path";
import * as iconv from "iconv-lite";
import * as cryptojs from "crypto";
import * as qiniu from "qiniu";
import { SuccessErrorEnum } from "@/common/enum/dict";

type FileDriver = "local" | "qiniu";

@Injectable()
export class UploadService {
  private readonly logger = new Logger(UploadService.name);
  private thunkDir: string;

  constructor(
    @InjectRepository(SysUploadEntity)
    private readonly sysUploadEntityRep: Repository<SysUploadEntity>,
    @Inject(ConfigService)
    private config: ConfigService
  ) {
    this.thunkDir = "thunk";
  }

  /**
   * 优先读 app.file.driver；未配时兼容旧字段 app.file.isLocal
   */
  private resolveDriver(): FileDriver {
    const driver = this.config.get<string>("app.file.driver");
    if (driver === "local" || driver === "qiniu") {
      return driver;
    }
    const isLocal = this.config.get<boolean>("app.file.isLocal");
    return isLocal === false ? "qiniu" : "local";
  }

  private isLocalDriver(): boolean {
    return this.resolveDriver() === "local";
  }

  private getEnvDir(): string {
    return process.env.NODE_ENV === "production" ? "prod" : "test";
  }

  /** 仅允许白名单业务目录，禁止把任意 fileType 拼进路径 */
  private getBizDir(fileType: string): string {
    const allowed: Record<string, string> = {
      avatar: "avatar",
      driveScore: "driveScore"
    };
    return allowed[fileType] || "file";
  }

  /**
   * 对象 key / 本地相对路径：{env}/{biz}/{md5}{ext}
   */
  private buildObjectKey(fileType: string, newFileName: string): string {
    const prefix = (this.config.get<string>("qiniu.keyPrefix") || "").replace(/^\/+|\/+$/g, "");
    const base = `${this.getEnvDir()}/${this.getBizDir(fileType)}/${newFileName}`;
    return prefix ? `${prefix}/${base}` : base;
  }

  private joinUrl(domain: string, objectKey: string): string {
    const base = (domain || "").replace(/\/+$/, "");
    const key = objectKey.replace(/^\/+/, "").replace(/\\/g, "/");
    return `${base}/${key}`;
  }

  private assertQiniuConfig() {
    const accessKey = this.config.get<string>("qiniu.accessKey");
    const secretKey = this.config.get<string>("qiniu.secretKey");
    const bucket = this.config.get<string>("qiniu.bucket");
    const domain = this.config.get<string>("qiniu.domain");
    const missing: string[] = [];
    if (!accessKey) missing.push("qiniu.accessKey");
    if (!secretKey) missing.push("qiniu.secretKey");
    if (!bucket) missing.push("qiniu.bucket");
    if (!domain) missing.push("qiniu.domain");
    if (missing.length) {
      throw new Error(`七牛云配置不完整，缺少：${missing.join(", ")}`);
    }
  }

  private resolveQiniuZone(): qiniu.conf.Zone {
    const zoneName = (this.config.get<string>("qiniu.zone") || "z2").toLowerCase();
    const zoneMap: Record<string, qiniu.conf.Zone> = {
      z0: qiniu.zone.Zone_z0,
      z1: qiniu.zone.Zone_z1,
      z2: qiniu.zone.Zone_z2,
      na0: qiniu.zone.Zone_na0,
      as0: qiniu.zone.Zone_as0,
      cn_east_2: qiniu.zone.Zone_cn_east_2
    };
    return zoneMap[zoneName] || qiniu.zone.Zone_z2;
  }

  private createUploadToken(objectKey: string): string {
    this.assertQiniuConfig();
    const accessKey = this.config.get<string>("qiniu.accessKey");
    const secretKey = this.config.get<string>("qiniu.secretKey");
    const bucket = this.config.get<string>("qiniu.bucket");
    const mac = new qiniu.auth.digest.Mac(accessKey, secretKey);
    const putPolicy = new qiniu.rs.PutPolicy({
      scope: `${bucket}:${objectKey}`,
      expires: 3600
    });
    return putPolicy.uploadToken(mac);
  }

  private createFormUploader(): qiniu.form_up.FormUploader {
    const config = new qiniu.conf.Config({
      zone: this.resolveQiniuZone(),
      useHttpsDomain: true,
      useCdnDomain: true
    });
    return new qiniu.form_up.FormUploader(config);
  }

  /**
   * 服务端代传至七牛（form put）
   */
  private async putToQiniu(objectKey: string, body: Buffer | string): Promise<void> {
    const uploadToken = this.createUploadToken(objectKey);
    const formUploader = this.createFormUploader();
    const putExtra = new qiniu.form_up.PutExtra();

    try {
      const result = await formUploader.put(uploadToken, objectKey, body, putExtra);
      if (!result.ok()) {
        const statusCode = result?.resp?.statusCode;
        this.logger.error(`七牛上传失败 status=${statusCode} key=${objectKey}`);
        throw new Error(`七牛上传失败，status=${statusCode}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`七牛上传异常 key=${objectKey} msg=${message}`);
      throw new Error(`七牛上传失败：${message}`);
    }
  }

  /**
   * 单文件上传
   */
  async singleFileUpload(file: Express.Multer.File, fileType: string) {
    const fileSize = Number((file.size / 1024 / 1024).toFixed(2));
    if (fileSize > this.config.get("app.file.maxSize")) {
      return ResultData.fail(500, `文件大小不能超过${this.config.get("app.file.maxSize")}MB`);
    }

    let res: { fileName: string; newFileName: string; url: string };
    try {
      if (this.isLocalDriver()) {
        res = this.saveFileLocal(file, fileType);
      } else {
        res = await this.saveFileQiniu(file, fileType);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "上传失败";
      return ResultData.fail(500, message);
    }

    const uploadId = generateUUID();
    await this.sysUploadEntityRep.save({
      uploadId,
      ...res,
      ext: path.extname(res.newFileName),
      size: file.size
    });
    return ResultData.ok(res);
  }

  getChunkUploadId() {
    const uploadId = generateUUID();
    return ResultData.ok({
      uploadId: uploadId
    });
  }

  chunkFileUpload(file: Express.Multer.File, body: ChunkFileDto) {
    const rootPath = process.cwd();
    const baseDirPath = path.join(rootPath, this.config.get("app.file.location"));
    const chunckDirPath = path.join(baseDirPath, this.thunkDir, body.uploadId);
    if (!fs.existsSync(chunckDirPath)) {
      this.mkdirsSync(chunckDirPath);
    }
    const chunckFilePath = path.join(chunckDirPath, `${body.uploadId}${body.fileName}@${body.index}`);
    if (fs.existsSync(chunckFilePath)) {
      return ResultData.ok();
    } else {
      fs.writeFileSync(chunckFilePath, file.buffer);
      return ResultData.ok();
    }
  }

  checkChunkFile(body) {
    const rootPath = process.cwd();
    const baseDirPath = path.join(rootPath, this.config.get("app.file.location"));
    const chunckDirPath = path.join(baseDirPath, this.thunkDir, body.uploadId);
    const chunckFilePath = path.join(chunckDirPath, `${body.uploadId}${body.fileName}@${body.index}`);
    if (!fs.existsSync(chunckFilePath)) {
      return ResultData.fail(500, "文件不存在");
    } else {
      return ResultData.ok();
    }
  }

  mkdirsSync(dirname) {
    if (fs.existsSync(dirname)) {
      return true;
    } else {
      if (this.mkdirsSync(path.dirname(dirname))) {
        fs.mkdirSync(dirname);
        return true;
      }
    }
  }

  async chunkMergeFile(body: ChunkMergeFileDto) {
    const { uploadId, fileName } = body;
    const rootPath = process.cwd();
    const baseDirPath = path.join(rootPath, this.config.get("app.file.location"));
    const sourceFilesDir = path.join(baseDirPath, this.thunkDir, uploadId);

    if (!fs.existsSync(sourceFilesDir)) {
      return ResultData.fail(500, "文件不存在");
    }

    const newFileName = this.getNewFileName(fileName);
    const targetFile = path.join(baseDirPath, newFileName);
    await this.thunkStreamMerge(sourceFilesDir, targetFile);

    const stats = fs.statSync(targetFile);
    const fileBuffer = fs.readFileSync(targetFile);
    const hash = cryptojs.createHash("md5").update(fileBuffer).digest("hex");
    const hashedName = `${hash}${path.extname(newFileName)}`;
    const objectKey = this.buildObjectKey("file", hashedName);

    if (!this.isLocalDriver()) {
      try {
        await this.putToQiniu(objectKey, fileBuffer);
      } catch (err) {
        const message = err instanceof Error ? err.message : "上传失败";
        return ResultData.fail(500, message);
      } finally {
        if (fs.existsSync(targetFile)) {
          fs.unlinkSync(targetFile);
        }
      }

      const data = {
        fileName: objectKey,
        newFileName: hashedName,
        url: this.joinUrl(this.config.get("qiniu.domain"), objectKey)
      };
      await this.sysUploadEntityRep.save({
        uploadId,
        ...data,
        ext: path.extname(data.newFileName),
        size: stats.size,
        status: SuccessErrorEnum.SUCCESS
      });
      return ResultData.ok(data);
    }

    const relativeFilePath = targetFile.replace(baseDirPath, "").replace(/\\/g, "/");
    const serveRoot = this.config.get("app.file.serveRoot") || "";
    const fileNamePath = `${serveRoot}${relativeFilePath}`.replace(/\\/g, "/");
    const url = this.config.get("app.file.domain") + fileNamePath.replaceAll("\\", "/");
    const data = {
      fileName: fileNamePath,
      newFileName: newFileName,
      url: url
    };
    await this.sysUploadEntityRep.save({
      uploadId,
      ...data,
      ext: path.extname(data.newFileName),
      size: stats.size
    });
    return ResultData.ok(data);
  }

  async thunkStreamMerge(sourceFilesDir, targetFile) {
    const fileList = fs
      .readdirSync(sourceFilesDir)
      .filter(file => fs.lstatSync(path.join(sourceFilesDir, file)).isFile())
      .sort((a, b) => parseInt(a.split("@")[1]) - parseInt(b.split("@")[1]))
      .map(name => ({
        name,
        filePath: path.join(sourceFilesDir, name)
      }));

    const fileWriteStream = fs.createWriteStream(targetFile);
    let onResolve: (value) => void;
    const callbackPromise = new Promise(resolve => {
      onResolve = resolve;
    });
    this.thunkStreamMergeProgress(fileList, fileWriteStream, sourceFilesDir, onResolve);
    return callbackPromise;
  }

  thunkStreamMergeProgress(fileList, fileWriteStream, sourceFilesDir, onResolve) {
    if (!fileList.length) {
      fs.rmdirSync(sourceFilesDir, { recursive: true });
      onResolve();
      return;
    }

    const { filePath: chunkFilePath } = fileList.shift();
    const currentReadStream = fs.createReadStream(chunkFilePath);
    currentReadStream.pipe(fileWriteStream, { end: false });
    currentReadStream.on("end", () => {
      this.thunkStreamMergeProgress(fileList, fileWriteStream, sourceFilesDir, onResolve);
    });
  }

  saveFileLocal(file: Express.Multer.File, fileType: string) {
    const fileDir = `/${this.getEnvDir()}/${this.getBizDir(fileType)}`;
    const baseDirPath = path.join(process.cwd(), this.config.get("app.file.location"));
    const originalname = iconv.decode(Buffer.from(file.originalname, "binary"), "utf8");
    const hash = cryptojs.createHash("md5").update(file.buffer).digest("hex");
    const newFileName = `${hash}${path.extname(originalname)}`;
    const targetFile = path.join(baseDirPath, fileDir, newFileName);
    const sourceFilesDir = path.dirname(targetFile);
    const relativeFilePath = targetFile.replace(baseDirPath, "");

    if (!fs.existsSync(sourceFilesDir)) {
      this.mkdirsSync(sourceFilesDir);
    }
    fs.writeFileSync(targetFile, file.buffer);

    const fileName = path.join(this.config.get("app.file.serveRoot"), relativeFilePath);
    const url = this.config.get("app.file.domain") + fileName.replaceAll("\\", "/");
    return {
      fileName: fileName,
      newFileName: newFileName,
      url: url
    };
  }

  /**
   * 保存到七牛：key 与本地 avatar 规则一致 {env}/{biz}/{md5}{ext}
   */
  async saveFileQiniu(file: Express.Multer.File, fileType: string) {
    const originalname = iconv.decode(Buffer.from(file.originalname, "binary"), "utf8");
    const hash = cryptojs.createHash("md5").update(file.buffer).digest("hex");
    const newFileName = `${hash}${path.extname(originalname)}`;
    const objectKey = this.buildObjectKey(fileType, newFileName);

    await this.putToQiniu(objectKey, file.buffer);

    return {
      fileName: objectKey,
      newFileName: newFileName,
      url: this.joinUrl(this.config.get("qiniu.domain"), objectKey)
    };
  }

  getNewFileName(originalname: string): string {
    if (!originalname) {
      return originalname;
    }
    const newFileNameArr = originalname.split(".");
    newFileNameArr[newFileNameArr.length - 2] = `${newFileNameArr[newFileNameArr.length - 2]}_${new Date().getTime()}`;
    return newFileNameArr.join(".");
  }

  async getChunkUploadResult(uploadId: string) {
    const data = await this.sysUploadEntityRep.findOne({
      where: { uploadId },
      select: ["status", "fileName", "newFileName", "url"]
    });

    if (data) {
      return ResultData.ok({
        data: data,
        msg: data.status === SuccessErrorEnum.SUCCESS ? "上传成功" : "上传中"
      });
    } else {
      return ResultData.fail(500, "文件不存在");
    }
  }

  /**
   * 旧 COS 客户端直传授权：一期仅服务端代传七牛，此接口保留路径但明确废弃
   */
  getAuthorization(_Key: string) {
    return ResultData.fail(500, "已改为服务端代传七牛，客户端 COS 授权接口已废弃，请使用 POST /common/upload");
  }
}