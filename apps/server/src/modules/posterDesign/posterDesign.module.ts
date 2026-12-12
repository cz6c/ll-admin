import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { PosterDesignController } from "./posterDesign.controller";
import { PosterDesignService } from "./posterDesign.service";
import { PosterDesignEntity } from "./entities/posterDesign.entity";

@Module({
  imports: [TypeOrmModule.forFeature([PosterDesignEntity])],
  controllers: [PosterDesignController],
  providers: [PosterDesignService]
})
export class PosterDesignModule {}
