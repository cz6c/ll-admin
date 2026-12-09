/**
 * 海报编辑开放接口（无登录，供 posterH5 调用）
 */
import { Controller, Post, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBody, ApiConsumes, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ApiResult } from "@/common/decorator";
import { PosterEditService } from "./posterEdit.service";

@ApiTags("posterEdit")
@Controller("posterEdit")
export class PosterEditController {
  constructor(private readonly posterEditService: PosterEditService) {}

  @ApiOperation({ summary: "海报-智能提取文字（云OCR+按框擦除）" })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    schema: {
      type: "object",
      properties: {
        file: { type: "string", format: "binary" }
      },
      required: ["file"]
    }
  })
  @ApiResult()
  @Post("/extractText")
  @UseInterceptors(FileInterceptor("file"))
  extractText(@UploadedFile() file: Express.Multer.File) {
    return this.posterEditService.extractText(file);
  }
}
