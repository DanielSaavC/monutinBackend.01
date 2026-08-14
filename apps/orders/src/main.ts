import { NestFactory } from '@nestjs/core';
import { OrdersModule } from './orders.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    OrdersModule,
    {
      transport: Transport.TCP,
      options: {
        host: '0.0.0.0',
        port: parseInt(process.env.ORDERS_SERVICE_PORT || '3003'),
      },
    },
  );
  await app.listen();
  console.log(
    `Orders microservice is listening on port ${process.env.ORDERS_SERVICE_PORT || '3003'}`,
  );
}
bootstrap();
