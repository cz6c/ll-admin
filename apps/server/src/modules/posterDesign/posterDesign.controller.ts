/**
 * 海报设计稿 HTTP 入口
 * 薄控制器：鉴权用户态透传 Service
 */
import { Body, Controller, Get, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ApiResult, GetRequestUser, RequestUserPayload } from "@/common/decorator";
import { PosterDesignDetailDto, PosterDesignListItemDto, UpsertPosterDesignDto } from "./dto/posterDesign.dto";
import { PosterDesignService } from "./posterDesign.service";

@ApiTags("posterDesign")
@ApiBearerAuth()
@Controller("posterDesign")
export class PosterDesignController {
  constructor(private readonly posterDesignService: PosterDesignService) {}

  @ApiOperation({ summary: "设计稿列表" })
  @ApiResult(PosterDesignListItemDto, true)
  @Get("list")
  list(@GetRequestUser("user") user: RequestUserPayload["user"]) {
    return this.posterDesignService.list(user.userId);
  }

  @ApiOperation({ summary: "设计稿详情" })
  @ApiResult(PosterDesignDetailDto)
  @Get("detail/:id")
  detail(@Param("id") id: string, @GetRequestUser("user") user: RequestUserPayload["user"]) {
    return this.posterDesignService.detail(user.userId, Number(id));
  }

  @ApiOperation({ summary: "新增或更新设计稿" })
  @ApiBody({ type: UpsertPosterDesignDto })
  @ApiResult(PosterDesignDetailDto)
  @Post("upsert")
  upsert(@Body() dto: UpsertPosterDesignDto, @GetRequestUser("user") user: RequestUserPayload["user"]) {
    return this.posterDesignService.upsert(user.userId, dto);
  }

  @ApiOperation({ summary: "删除设计稿" })
  @ApiResult()
  @Post("delete/:id")
  remove(@Param("id") id: string, @GetRequestUser("user") user: RequestUserPayload["user"]) {
    return this.posterDesignService.remove(user.userId, Number(id));
  }
}
