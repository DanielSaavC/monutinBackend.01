import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BusinessController } from './business.controller';
import { BusinessService } from './business.service';
import {
  Business,
  Category,
  Product,
  BusinessSchedule,
  BusinessStaff,
  CashierShift,
  CashierShiftEvent,
} from './entities/business.entity';
import { VisualRequestsModule } from './visual-requests/visual-requests.module';
import { VISUAL_REQUEST_ENTITIES } from './visual-requests/entities/visual-request.entity';
import { CatalogModule } from './catalog/catalog.module';
import { CATALOG_ENTITIES } from './catalog/entities/catalog.entity';
import { PROMOTION_ENTITIES } from './promotions/entities/promotion.entity';
import { PromotionsModule } from './promotions/promotions.module';
import { STORY_ENTITIES } from './stories/entities/story.entity';
import { StoriesModule } from './stories/stories.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: './.env',
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get<string>('DB_HOST'),
        port: configService.get<number>('DB_PORT'),
        username: configService.get<string>('DB_USERNAME'),
        password: configService.get<string>('DB_PASSWORD'),
        database: configService.get<string>('DB_NAME'),
        entities: [
          Business,
          Category,
          Product,
          BusinessSchedule,
          BusinessStaff,
          CashierShift,
          CashierShiftEvent,
          ...VISUAL_REQUEST_ENTITIES,
          ...CATALOG_ENTITIES,
          ...PROMOTION_ENTITIES,
          ...STORY_ENTITIES,
        ],
        synchronize:
          configService.get<string>('DB_SYNCHRONIZE', 'false') === 'true',
      }),
      inject: [ConfigService],
    }),
    TypeOrmModule.forFeature([
      Business,
      Category,
      Product,
      BusinessSchedule,
      BusinessStaff,
      CashierShift,
      CashierShiftEvent,
    ]),
    VisualRequestsModule,
    CatalogModule,
    PromotionsModule,
    StoriesModule,
  ],
  controllers: [BusinessController],
  providers: [BusinessService],
})
export class BusinessModule {}
