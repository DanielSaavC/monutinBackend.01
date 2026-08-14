import { NestFactory } from '@nestjs/core';
import { AuthModule } from './auth.module';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';

async function bootstrap() {
  const app = await NestFactory.createMicroservice<MicroserviceOptions>(
    AuthModule,
    {
      transport: Transport.TCP,
      options: {
        host: '0.0.0.0',
        port: parseInt(process.env.AUTH_SERVICE_PORT || '3001'),
      },
    },
  );
  await app.listen();
  console.log(
    `Auth microservice is listening on port ${process.env.AUTH_SERVICE_PORT || '3001'}`,
  );
}
bootstrap();
