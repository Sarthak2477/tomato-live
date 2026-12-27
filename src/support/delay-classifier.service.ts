import { Injectable } from '@nestjs/common';
import type {
  DelayClassificationInput,
  DelayReason,
} from './support.types.js';

@Injectable()
export class DelayClassifierService {
  classify(input: DelayClassificationInput): DelayReason {
    const { order, timeline, attempts, riderLastSeen } = input;
    const orderStatus = String(order.status).toUpperCase();

    // 1. Payment has not succeeded.
    if (
      orderStatus === 'PENDING_PAYMENT' ||
      (order.paymentStatus &&
        !['PAID', 'SUCCEEDED'].includes(String(order.paymentStatus).toUpperCase()))
    ) {
      return 'PAYMENT_PENDING';
    }

    const hasActiveAssignment =
      order.hasActiveAssignment ??
      Boolean(
        order.assignments?.some(
          (assignment) => String(assignment.status).toUpperCase() === 'ACTIVE',
        ),
      );

    const hasAcceptedRider =
      hasActiveAssignment ||
      ['PICKED_UP', 'OUT_FOR_DELIVERY'].includes(orderStatus);

    // 2. A rider was assigned but stopped sending locations (> 60 seconds).
    if (
      hasAcceptedRider &&
      riderLastSeen instanceof Date &&
      Date.now() - riderLastSeen.getTime() > 60_000
    ) {
      return 'RIDER_OFFLINE';
    }

    // 3. Dispatch offers were created but timed out.
    const timedOutOffers = attempts.filter((attempt) =>
      ['EXPIRED', 'TIMEOUT', 'TIMED_OUT'].includes(
        String(attempt.status).toUpperCase(),
      ),
    );

    if (!hasAcceptedRider && timedOutOffers.length > 0) {
      return 'OFFER_TIMEOUTS';
    }

    // 4. Restaurant preparation is taking too long.
    const readyEvent = timeline.find(
      (event) => String(event.toStatus).toUpperCase() === 'READY',
    );

    const preparationOverdue =
      order.estimatedReadyAt != null &&
      !readyEvent &&
      new Date(order.estimatedReadyAt).getTime() < Date.now();

    if (preparationOverdue) {
      return 'RESTAURANT_SLOW';
    }

    // 5. No rider has been assigned and no offers timed out.
    if (!hasAcceptedRider && orderStatus === 'READY') {
      return 'NO_RIDER';
    }

    // 6. Rider has picked up the order / is travelling.
    if (['PICKED_UP', 'OUT_FOR_DELIVERY'].includes(orderStatus)) {
      return 'RIDER_EN_ROUTE';
    }

    if (!hasAcceptedRider && !['DELIVERED', 'CANCELLED'].includes(orderStatus)) {
      return 'NO_RIDER';
    }

    // 7. No evidence of a delay.
    return 'NOT_LATE';
  }
}
