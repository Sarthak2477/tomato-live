import { describe, expect, it, vi } from 'vitest';
import { TrackingGateway } from './tracking.gateway.js';
import type { TrackingEvent } from './tracking.types.js';

describe('TrackingGateway', () => {
  it('routes pmessage events to subscribed listeners and cleans up on unsubscribe', () => {
    const gateway = new TrackingGateway();
    const internal = gateway as unknown as {
      subscriber: { on: (ev: string, cb: (...args: any[]) => void) => void };
      channels: Map<string, unknown>;
      listenerCounts: Map<string, number>;
    };

    // Simulate pmessage handler registered in onModuleInit
    let pmessageHandler:
      | ((pattern: string, channel: string, message: string) => void)
      | undefined;

    vi.spyOn(internal.subscriber, 'on').mockImplementation((event, cb) => {
      if (event === 'pmessage') {
        pmessageHandler = cb;
      }
      return internal.subscriber as any;
    });

    internal.subscriber.on('pmessage', (_pattern, channel, message) => {
      const orderId = channel.replace('tracking:', '');
      const subject = internal.channels.get(orderId) as
        | { next: (v: TrackingEvent) => void }
        | undefined;
      if (!subject) return;
      subject.next(JSON.parse(message) as TrackingEvent);
    });

    const receivedA: TrackingEvent[] = [];
    const receivedB: TrackingEvent[] = [];

    const subA = gateway
      .subscribe('order-101')
      .subscribe((ev) => receivedA.push(ev));
    const subB = gateway
      .subscribe('order-101')
      .subscribe((ev) => receivedB.push(ev));

    expect(internal.listenerCounts.get('order-101')).toBe(2);

    const payload: TrackingEvent = {
      type: 'order_update',
      orderId: 'order-101',
      timestamp: '2026-12-26T12:00:00.000Z',
      data: { status: 'PICKED_UP' },
    };

    pmessageHandler?.('tracking:*', 'tracking:order-101', JSON.stringify(payload));

    expect(receivedA).toEqual([payload]);
    expect(receivedB).toEqual([payload]);

    subA.unsubscribe();
    expect(internal.listenerCounts.get('order-101')).toBe(1);
    expect(internal.channels.has('order-101')).toBe(true);

    subB.unsubscribe();
    expect(internal.listenerCounts.has('order-101')).toBe(false);
    expect(internal.channels.has('order-101')).toBe(false);
  });
});
