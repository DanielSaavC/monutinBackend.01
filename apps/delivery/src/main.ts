import { NestFactory } from '@nestjs/core';
import { DeliveryModule } from './delivery.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    DeliveryModule,
    {
      transport: Transport.TCP,
      options: {
        host: '0.0.0.0',
        port: parseInt(process.env.DELIVERY_SERVICE_PORT || '3004'),
      },
    },
  );
  await app.listen();
  console.log(
    `Delivery microservice is listening on port ${process.env.DELIVERY_SERVICE_PORT || '3004'}`,
  );
}
bootstrap();
