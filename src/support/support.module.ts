import { Module } from '@nestjs/common';
import { PrismaModule } from '../infrastructure/database/prisma.module.js';
import { RedisModule } from '../infrastructure/redis/redis.module.js';
import { TrackingModule } from '../tracking/tracking.module.js';
import { AdminController } from './admin.controller.js';
import { DelayClassifierService } from './delay-classifier.service.js';
import { GroqService } from './groq.service.js';
import { SupportToolsService } from './support-tools.service.js';
import { SupportController } from './support.controller.js';
import { SupportService } from './support.service.js';

@Module({
  imports: [PrismaModule, RedisModule, TrackingModule],
  controllers: [SupportController, AdminController],
  providers: [
    SupportService,
    SupportToolsService,
    DelayClassifierService,
    GroqService,
  ],
})
export class SupportModule {}
