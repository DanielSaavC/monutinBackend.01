import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { VisualRequestsModule } from '../visual-requests/visual-requests.module';
import { CatalogCodeService } from './catalog-code.service';
import { CatalogMessageController } from './catalog-message.controller';
import { CatalogService } from './catalog.service';
import { CATALOG_ENTITIES } from './entities/catalog.entity';

@Module({
  imports: [TypeOrmModule.forFeature(CATALOG_ENTITIES), VisualRequestsModule],
  controllers: [CatalogMessageController],
  providers: [CatalogCodeService, CatalogService],
  exports: [CatalogCodeService, CatalogService],
})
export class CatalogModule {}
