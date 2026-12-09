import { Module } from "@nestjs/common";
import { PluginsModule } from "@/plugins/plugins.module";
import { PosterEditController } from "./posterEdit.controller";
import { PosterEditService } from "./posterEdit.service";

@Module({
  imports: [PluginsModule],
  controllers: [PosterEditController],
  providers: [PosterEditService]
})
export class PosterEditModule {}
