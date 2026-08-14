import { NestFactory } from '@nestjs/core';
import { BusinessModule } from './business.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    BusinessModule,
    {
      transport: Transport.TCP,
      options: {
        host: '0.0.0.0',
        port: parseInt(process.env.BUSINESS_SERVICE_PORT || '3002'),
      },
    },
  );
  await app.listen();
  console.log(
    `Business microservice is listening on port ${process.env.BUSINESS_SERVICE_PORT || '3002'}`,
  );
}
bootstrap();
