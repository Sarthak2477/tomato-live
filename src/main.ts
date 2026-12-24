
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import {
  DocumentBuilder,
  SwaggerModule,
} from '@nestjs/swagger';

import { AppModule } from './app.module.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    rawBody: true,
  });

  // 1. Global API prefix
  app.setGlobalPrefix('api');

  // 2. Global request validation
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );

  // 3. Consistent error responses
  app.useGlobalFilters(new HttpExceptionFilter());

  // 4. Swagger configuration
  const swaggerConfig = new DocumentBuilder()
    .setTitle('Tomato Live API')
    .setDescription(
      'Backend API for order dispatch and live tracking',
    )
    .setVersion('1.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(
    app,
    swaggerConfig,
  );

  SwaggerModule.setup('docs', app, document);

  // 5. Start server
  const port = process.env.PORT || 3000;

  await app.listen(port);

  console.log(`Tomato Live running on port ${port}`);
  console.log(`API: http://localhost:${port}/api`);
  console.log(`Swagger: http://localhost:${port}/docs`);
}

bootstrap();
