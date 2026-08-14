import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { GatewayModule } from './gateway.module';
import { requestLogPath } from './notifications/request-log-path';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(GatewayModule, {
    bodyParser: false,
  });

  // Business, product and driver images arrive as compressed data URLs. Keep
  // the limit bounded, but above Express' 100 KB default so valid photos are
  // not rejected before reaching the corresponding microservice.
  app.useBodyParser('json', { limit: '5mb' });
  app.useBodyParser('urlencoded', { limit: '5mb', extended: true });

  app.use((req: Request, res: Response, next: NextFunction) => {
    console.log(
      `[GATEWAY REQUEST] ${req.method} ${requestLogPath(req.originalUrl)}`,
    );
    next();
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      forbidUnknownValues: false,
    }),
  );

  app.setGlobalPrefix('api');

  const port = Number(process.env.GATEWAY_PORT || 3000);

  await app.listen(port, '0.0.0.0');

  console.log(`Gateway is running on: http://0.0.0.0:${port}/api`);
  console.log(`Gateway LAN URL: http://192.168.0.16:${port}/api`);
}

void bootstrap();
