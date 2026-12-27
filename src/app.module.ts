import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './infrastructure/database/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { EvalModule } from './eval/eval.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PaymentsModule } from './payments/payment.module.js';
import { RidersModule } from './riders/riders.module.js';
import { QueuesModule } from './infrastructure/queues/queues.module.js';
import { DispatchModule } from './dispatch/dispatch.module.js';
import { TrackingModule } from './tracking/tracking.module.js';
import { SupportModule } from './support/support.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HealthModule,
    PrismaModule,
    AuthModule,
    EvalModule,
    OrdersModule,
    PaymentsModule,
    QueuesModule,
    RidersModule,
    DispatchModule,
    TrackingModule,
    SupportModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
