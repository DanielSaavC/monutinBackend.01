import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import {
  BusinessPaymentRecord,
  DeliveryOffer,
  Order,
  OrderEvent,
  OrderItem,
} from './entities/order.entity';
import {
  BalanceMovement,
  HamuiQrConfig,
  InternalBalanceAccount,
  PaymentProof,
  PaymentTransaction,
  PayoutMethod,
  PayoutMethodHistory,
  WithdrawalProof,
  WithdrawalRequest,
} from './entities/hamui-finance.entity';
import { HamuiFinanceService } from './hamui-finance.service';
import { PromotionPricingService } from './promotion-pricing.service';

const financeEntities = [
  PaymentTransaction,
  PaymentProof,
  HamuiQrConfig,
  PayoutMethod,
  PayoutMethodHistory,
  InternalBalanceAccount,
  BalanceMovement,
  WithdrawalRequest,
  WithdrawalProof,
];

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
          Order,
          OrderItem,
          DeliveryOffer,
          BusinessPaymentRecord,
          OrderEvent,
          ...financeEntities,
        ],
        synchronize:
          configService.get<string>('DB_SYNCHRONIZE', 'false') === 'true',
      }),
      inject: [ConfigService],
    }),
    TypeOrmModule.forFeature([
      Order,
      OrderItem,
      DeliveryOffer,
      BusinessPaymentRecord,
      OrderEvent,
      ...financeEntities,
    ]),
  ],
  controllers: [OrdersController],
  providers: [OrdersService, HamuiFinanceService, PromotionPricingService],
})
export class OrdersModule {}
