import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PROMOTION_ENTITIES } from './entities/promotion.entity';
import { PromotionsMessageController } from './promotions-message.controller';
import { PromotionsService } from './promotions.service';

@Module({
  imports: [TypeOrmModule.forFeature(PROMOTION_ENTITIES)],
  controllers: [PromotionsMessageController],
  providers: [PromotionsService],
  exports: [PromotionsService],
})
export class PromotionsModule {}
