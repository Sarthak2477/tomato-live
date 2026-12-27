import { Injectable } from '@nestjs/common';
import { DelayClassifierService } from './delay-classifier.service.js';
import { GroqService } from './groq.service.js';
import { SupportToolsService } from './support-tools.service.js';
import type {
  DelayReason,
  SupportChatResponse,
  SupportFacts,
} from './support.types.js';

@Injectable()
export class SupportService {
  constructor(
    private readonly tools: SupportToolsService,
    private readonly classifier: DelayClassifierService,
    private readonly groq: GroqService,
  ) {}

  private templateAnswer(reason: DelayReason, facts: SupportFacts): string {
    const templates: Record<DelayReason, string> = {
      PAYMENT_PENDING:
        'Your order is waiting for payment confirmation. ' +
        'We will continue processing it once the payment is confirmed.',
      RESTAURANT_SLOW:
        'The restaurant is taking longer than expected to prepare your order. ' +
        'We are monitoring its progress.',
      NO_RIDER:
        'We have not yet assigned a delivery rider to your order. ' +
        'Our dispatch system is continuing to look for an available rider.',
      OFFER_TIMEOUTS:
        'Previous rider offers expired without being accepted. ' +
        'Our dispatch system is trying to find another available rider.',
      RIDER_OFFLINE:
        'We have temporarily stopped receiving location updates from your assigned rider. ' +
        'The latest delivery location may not be current.',
      RIDER_EN_ROUTE:
        'Your order has been picked up and your rider is on the way.',
      NOT_LATE:
        'Your order is currently progressing without a detected delay.',
    };

    let answer = templates[reason] || templates.NOT_LATE;

    if (facts.eta?.minutes != null) {
      answer += ` The current estimated arrival time is approximately ${facts.eta.minutes} minutes.`;
    }

    return answer;
  }

  async answerCustomer(
    customerUserId: string,
    orderId: string,
    message: string,
  ): Promise<SupportChatResponse> {
    const [order, myOrders, timeline, attempts, eta] = await Promise.all([
      this.tools.getOrderContext(customerUserId, orderId),
      this.tools.listMyOrders(customerUserId),
      this.tools.getOrderTimeline(customerUserId, orderId),
      this.tools.getDispatchAttempts(customerUserId, orderId),
      this.tools.getEta(customerUserId, orderId),
    ]);

    const riderLastSeen = await this.tools.getRiderLastSeen(
      order.activeRiderId,
    );

    const delayReason = this.classifier.classify({
      order,
      timeline,
      attempts,
      eta,
      riderLastSeen,
    });

    const facts: SupportFacts = {
      order: {
        id: order.id,
        status: order.status,
        total: order.total,
        paymentStatus: order.paymentStatus ?? null,
      },
      myOrders,
      timeline,
      dispatchAttempts: attempts,
      eta,
      delayReason,
    };

    const llmAnswer = await this.groq.explain(
      message,
      facts as unknown as Record<string, unknown>,
    );

    const answer = llmAnswer || this.templateAnswer(delayReason, facts);

    return {
      answer,
      facts,
      source: llmAnswer ? 'groq' : 'template',
    };
  }

  async getAdminDelays() {
    const activeOrders = await this.tools.getAdminActiveOrdersWithContext();

    const counts: Record<DelayReason, number> = {
      PAYMENT_PENDING: 0,
      RESTAURANT_SLOW: 0,
      NO_RIDER: 0,
      OFFER_TIMEOUTS: 0,
      RIDER_OFFLINE: 0,
      RIDER_EN_ROUTE: 0,
      NOT_LATE: 0,
    };

    for (const item of activeOrders) {
      const reason = this.classifier.classify({
        order: item.order,
        timeline: item.timeline,
        attempts: item.attempts,
        eta: null,
        riderLastSeen: item.riderLastSeen,
      });

      counts[reason]++;
    }

    return {
      generatedAt: new Date().toISOString(),
      window: '24 hours',
      totalOrders: activeOrders.length,
      delays: counts,
    };
  }
}
