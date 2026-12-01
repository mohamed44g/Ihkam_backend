import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { API_VERSION } from '../config/api.config.js';

export const configureSwagger = (app: INestApplication): void => {
  const config = new DocumentBuilder()
    .setTitle('Ehkam API')
    .setDescription(
      'واجهة شركة إحكام القانون للمحاماة والاستشارات القانونية. التعاقد المعتمد موجود في docs/api-contract.md.',
    )
    .setVersion(API_VERSION)
    .addTag('System', 'مؤشرات صحة الخدمة')
    .addTag('Services', 'كتالوج الخدمات القانونية')
    .addTag('Service requests', 'طلبات الخدمات والمرفقات')
    .addTag('Appointments', 'مواعيد الاستشارات')
    .addTag('Payments', 'الدفع الإلكتروني وwebhooks')
    .build();

  const documentFactory = () =>
    SwaggerModule.createDocument(app, config, {
      operationIdFactory: (_controllerKey, methodKey) => methodKey,
    });

  SwaggerModule.setup('docs', app, documentFactory, {
    useGlobalPrefix: true,
    customSiteTitle: 'Ehkam API · Development Docs',
  });
};
