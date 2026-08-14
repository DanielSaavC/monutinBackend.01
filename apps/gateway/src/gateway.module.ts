import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { GatewayController } from './gateway.controller';
import { GatewayService } from './gateway.service';
import { AppGateway } from './app.gateway';
import { JwtModule } from '@nestjs/jwt';
import { JwtRolesGuard } from './auth/jwt-roles.guard';
import { VisualRequestsController } from './visual-requests.controller';
import { CatalogController } from './catalog.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { QuotationRealtimeSubscriber } from './quotation-realtime.subscriber';
import { PromotionsController } from './promotions.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationsService } from './notifications/notifications.service';
import { NotificationRealtimeSubscriber } from './notifications/notification-realtime.subscriber';
import { NotificationProducerSweepService } from './notifications/notification-producer-sweep.service';
import { FcmPushDispatcherService } from './notifications/push/fcm-push-dispatcher.service';
import { NotificationPushWorkerService } from './notifications/push/notification-push-worker.service';
import { PUSH_DISPATCHER } from './notifications/push/push-dispatcher';
import { StoriesController } from './stories.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: './.env',
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres',
        host: configService.get<string>('DB_HOST', 'localhost'),
        port: configService.get<number>('DB_PORT', 5432),
        username: configService.get<string>('DB_USERNAME'),
        password: configService.get<string>('DB_PASSWORD'),
        database: configService.get<string>('DB_NAME'),
        entities: [],
        synchronize: false,
      }),
    }),
    ClientsModule.registerAsync([
      {
        name: 'AUTH_SERVICE',
        imports: [ConfigModule],
        useFactory: (configService: ConfigService) => ({
          transport: Transport.TCP,
          options: {
            host: configService.get<string>('AUTH_HOST', 'localhost'),
            port: configService.get<number>('AUTH_SERVICE_PORT', 3001),
          },
        }),
        inject: [ConfigService],
      },
      {
        name: 'BUSINESS_SERVICE',
        imports: [ConfigModule],
        useFactory: (configService: ConfigService) => ({
          transport: Transport.TCP,
          options: {
            host: configService.get<string>('BUSINESS_HOST', 'localhost'),
            port: configService.get<number>('BUSINESS_SERVICE_PORT', 3002),
          },
        }),
        inject: [ConfigService],
      },
      {
        name: 'ORDERS_SERVICE',
        imports: [ConfigModule],
        useFactory: (configService: ConfigService) => ({
          transport: Transport.TCP,
          options: {
            host: configService.get<string>('ORDERS_HOST', 'localhost'),
            port: configService.get<number>('ORDERS_SERVICE_PORT', 3003),
          },
        }),
        inject: [ConfigService],
      },
      {
        name: 'DELIVERY_SERVICE',
        imports: [ConfigModule],
        useFactory: (configService: ConfigService) => ({
          transport: Transport.TCP,
          options: {
            host: configService.get<string>('DELIVERY_HOST', 'localhost'),
            port: configService.get<number>('DELIVERY_SERVICE_PORT', 3004),
          },
        }),
        inject: [ConfigService],
      },
    ]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET'),
      }),
      inject: [ConfigService],
    }),
  ],
  controllers: [
    GatewayController,
    VisualRequestsController,
    CatalogController,
    PromotionsController,
    NotificationsController,
    StoriesController,
  ],
  providers: [
    GatewayService,
    AppGateway,
    JwtRolesGuard,
    NotificationsService,
    NotificationRealtimeSubscriber,
    NotificationProducerSweepService,
    QuotationRealtimeSubscriber,
    FcmPushDispatcherService,
    NotificationPushWorkerService,
    {
      provide: PUSH_DISPATCHER,
      useExisting: FcmPushDispatcherService,
    },
  ],
})
export class GatewayModule {}
