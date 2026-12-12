import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { HttpService } from "@nestjs/axios";

type Code2SessionResponse = {
  openid?: string;
  session_key?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
};

type StableTokenResponse = {
  access_token?: string;
  expires_in?: number;
  errcode?: number;
  errmsg?: string;
};

type SubscribeSendResponse = {
  errcode?: number;
  errmsg?: string;
};

export type WechatSubscribeMessageData = Record<string, { value: string }>;

export type WechatSubscribeSendResult = {
  ok: boolean;
  errcode?: number;
  errmsg?: string;
  unauthorized?: boolean;
};

/** 过期或无效 access_token，刷新后重试一次 */
const ACCESS_TOKEN_RETRY_ERRCODES = new Set([40001, 42001]);
/** 用户未授权 / 拒绝 / 没有可用的一次性订阅次数 */
const UNAUTHORIZED_ERRCODES = new Set([43101]);
const UNAUTHORIZED_ERRMSG_RE = /拒绝|没有订阅|未订阅|user\s*refus|not\s*subscri|no\s*subscri/i;

@Injectable()
export class WechatService {
  private readonly logger = new Logger(WechatService.name);
  private accessToken: string | null = null;
  private accessTokenExpireAt = 0;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpService: HttpService
  ) {}

  async code2Session(code: string): Promise<{ openid: string }> {
    const { appId, appSecret } = this.getWechatAppConfig();
    if (!code) {
      throw new Error("wechat_code_missing");
    }
    const response = await this.httpService.axiosRef.get<Code2SessionResponse>("https://api.weixin.qq.com/sns/jscode2session", {
      params: {
        appid: appId,
        secret: appSecret,
        js_code: code,
        grant_type: "authorization_code"
      }
    });
    const data = response.data || {};
    if (data.errcode) {
      if (data.errcode === 40029) {
        throw new Error("wechat_code_invalid");
      }
      if (data.errcode === 45011) {
        throw new Error("wechat_rate_limited");
      }
      throw new Error(`wechat_code2session_${data.errcode}`);
    }
    if (!data.openid) {
      throw new Error("wechat_openid_missing");
    }
    return {
      openid: data.openid
    };
  }

  /**
   * H5 公众号网页授权：用 oauth code 换 openid
   * @note 需配置具备网页授权能力的 appId/appSecret（与小程序凭证可能不同）
   */
  async oauthCode2Openid(code: string): Promise<{ openid: string }> {
    const { appId, appSecret } = this.getWechatAppConfig();
    if (!code) {
      throw new Error("wechat_code_missing");
    }
    const response = await this.httpService.axiosRef.get<Code2SessionResponse>(
      "https://api.weixin.qq.com/sns/oauth2/access_token",
      {
        params: {
          appid: appId,
          secret: appSecret,
          code,
          grant_type: "authorization_code"
        }
      }
    );
    const data = response.data || {};
    if (data.errcode) {
      if (data.errcode === 40029 || data.errcode === 40163) {
        throw new Error("wechat_code_invalid");
      }
      throw new Error(`wechat_oauth_${data.errcode}`);
    }
    if (!data.openid) {
      throw new Error("wechat_openid_missing");
    }
    return { openid: data.openid };
  }

  /**
   * 发送小程序一次性订阅消息。
   * access_token 过期时自动强制刷新并重试一次；网络错误以 errcode=-1 返回，不抛给调用方。
   */
  async sendSubscribeMessage(params: {
    openid: string;
    templateId: string;
    page?: string;
    data: WechatSubscribeMessageData;
    miniprogramState?: string;
  }): Promise<WechatSubscribeSendResult> {
    try {
      let data = await this.requestSubscribeSend(params, await this.getAccessToken());
      const firstCode = data.errcode ?? 0;
      if (ACCESS_TOKEN_RETRY_ERRCODES.has(firstCode)) {
        data = await this.requestSubscribeSend(params, await this.getAccessToken(true));
      }
      const errcode = data.errcode ?? 0;
      if (errcode === 0) {
        return { ok: true };
      }
      const errmsg = data.errmsg || "wechat_subscribe_send_failed";
      this.logger.warn(`wechat subscribe send failed: errcode=${errcode} errmsg=${errmsg}`);
      return {
        ok: false,
        errcode,
        errmsg,
        unauthorized: this.isUnauthorizedError(errcode, errmsg)
      };
    } catch (error: unknown) {
      const errmsg = error instanceof Error ? error.message : "network_error";
      this.logger.warn(`wechat subscribe send network error: ${errmsg}`);
      return { ok: false, errcode: -1, errmsg };
    }
  }

  private async requestSubscribeSend(
    params: {
      openid: string;
      templateId: string;
      page?: string;
      data: WechatSubscribeMessageData;
      miniprogramState?: string;
    },
    accessToken: string
  ): Promise<SubscribeSendResponse> {
    const response = await this.httpService.axiosRef.post<SubscribeSendResponse>(
      "https://api.weixin.qq.com/cgi-bin/message/subscribe/send",
      {
        touser: params.openid,
        template_id: params.templateId,
        page: params.page,
        miniprogram_state: params.miniprogramState || "formal",
        lang: "zh_CN",
        data: params.data
      },
      {
        params: { access_token: accessToken },
        timeout: 15000
      }
    );
    return response.data || {};
  }

  /**
   * 稳定版 access_token，内存缓存，到期前 5 分钟刷新。
   * 请求体含 appSecret，日志只记录 errcode/errmsg。
   */
  private async getAccessToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.accessToken && now < this.accessTokenExpireAt) {
      return this.accessToken;
    }
    const { appId, appSecret } = this.getWechatAppConfig();
    const response = await this.httpService.axiosRef.post<StableTokenResponse>(
      "https://api.weixin.qq.com/cgi-bin/stable_token",
      {
        grant_type: "client_credential",
        appid: appId,
        secret: appSecret,
        force_refresh: forceRefresh
      },
      { timeout: 15000 }
    );
    const data = response.data || {};
    if (data.errcode || !data.access_token) {
      this.logger.error(`wechat stable_token failed: errcode=${data.errcode ?? "missing_token"} errmsg=${data.errmsg || ""}`);
      throw new Error(`wechat_stable_token_${data.errcode ?? "missing_token"}`);
    }
    const expiresIn = Number(data.expires_in || 7200);
    this.accessToken = data.access_token;
    this.accessTokenExpireAt = now + Math.max(60, expiresIn - 300) * 1000;
    return this.accessToken;
  }

  private getWechatAppConfig(): { appId: string; appSecret: string } {
    const appId = this.configService.get<string>("wechat.appId");
    const appSecret = this.configService.get<string>("wechat.appSecret");
    if (!appId || !appSecret) {
      throw new Error("wechat_config_missing");
    }
    return { appId, appSecret };
  }

  private isUnauthorizedError(errcode: number, errmsg: string): boolean {
    if (UNAUTHORIZED_ERRCODES.has(errcode)) {
      return true;
    }
    return UNAUTHORIZED_ERRMSG_RE.test(errmsg || "");
  }
}
