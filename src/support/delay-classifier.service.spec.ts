import { describe, expect, it } from 'vitest';
import { DelayClassifierService } from './delay-classifier.service.js';

describe('DelayClassifierService', () => {
  const classifier = new DelayClassifierService();

  it('returns PAYMENT_PENDING when order is awaiting payment', () => {
    expect(
      classifier.classify({
        order: { status: 'PENDING_PAYMENT', paymentStatus: 'PENDING' },
        timeline: [],
        attempts: [],
        eta: null,
      }),
    ).toBe('PAYMENT_PENDING');
  });

  it('returns RIDER_OFFLINE when assigned rider has not pinged for > 60s', () => {
    expect(
      classifier.classify({
        order: {
          status: 'PICKED_UP',
          paymentStatus: 'SUCCEEDED',
          assignments: [{ status: 'ACTIVE' }],
        },
        timeline: [{ toStatus: 'READY' }],
        attempts: [{ status: 'ACCEPTED' }],
        eta: null,
        riderLastSeen: new Date(Date.now() - 90_000),
      }),
    ).toBe('RIDER_OFFLINE');
  });

  it('returns OFFER_TIMEOUTS when no rider accepted and offers expired', () => {
    expect(
      classifier.classify({
        order: { status: 'READY', paymentStatus: 'SUCCEEDED' },
        timeline: [{ toStatus: 'READY' }],
        attempts: [{ status: 'EXPIRED' }, { status: 'EXPIRED' }],
        eta: null,
      }),
    ).toBe('OFFER_TIMEOUTS');
  });

  it('returns RESTAURANT_SLOW when estimatedReadyAt passed without READY event', () => {
    expect(
      classifier.classify({
        order: {
          status: 'ACCEPTED',
          paymentStatus: 'SUCCEEDED',
          estimatedReadyAt: new Date(Date.now() - 5 * 60_000),
        },
        timeline: [{ toStatus: 'ACCEPTED' }],
        attempts: [],
        eta: null,
      }),
    ).toBe('RESTAURANT_SLOW');
  });

  it('returns NO_RIDER when order is READY with no active rider and no expired offers', () => {
    expect(
      classifier.classify({
        order: { status: 'READY', paymentStatus: 'SUCCEEDED' },
        timeline: [{ toStatus: 'READY' }],
        attempts: [{ status: 'PENDING' }],
        eta: null,
      }),
    ).toBe('NO_RIDER');
  });

  it('returns RIDER_EN_ROUTE when order is PICKED_UP and rider is active', () => {
    expect(
      classifier.classify({
        order: {
          status: 'PICKED_UP',
          paymentStatus: 'SUCCEEDED',
          assignments: [{ status: 'ACTIVE' }],
        },
        timeline: [{ toStatus: 'READY' }, { toStatus: 'PICKED_UP' }],
        attempts: [{ status: 'ACCEPTED' }],
        eta: { minutes: 10, estimatedDeliveryAt: new Date().toISOString() },
        riderLastSeen: new Date(Date.now() - 10_000),
      }),
    ).toBe('RIDER_EN_ROUTE');
  });

  it('returns NOT_LATE when order is completed with no delay indicators', () => {
    expect(
      classifier.classify({
        order: { status: 'DELIVERED', paymentStatus: 'SUCCEEDED' },
        timeline: [{ toStatus: 'READY' }, { toStatus: 'DELIVERED' }],
        attempts: [{ status: 'ACCEPTED' }],
        eta: null,
      }),
    ).toBe('NOT_LATE');
  });
});
