import './env';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';

async function bootstrap() {
  for (const v of ['DATABASE_URL', 'AUTH_DATABASE_URL']) {
    if (!process.env[v]) throw new Error(`Falta a variável ${v} (veja apps/api/.env.example).`);
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });
  app.setGlobalPrefix('api');
  // Quem está à frente da API (a web Next.js e, em produção, o Nginx) informa o IP real em X-Forwarded-For.
  // Só confiamos nesse cabeçalho vindo dessas origens; o padrão é a própria máquina.
  app.set('trust proxy', process.env.TRUST_PROXY ?? 'loopback');
  app.enableCors({
    origin: (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(','),
    credentials: true,
    allowedHeaders: ['Content-Type', 'Accept-Language'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  });
  app.enableShutdownHooks();
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
  console.log(`API ouvindo em http://localhost:${port}/api`);
}
bootstrap();
