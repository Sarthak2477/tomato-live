import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DelayClassifierService } from './delay-classifier.service.js';
import { SupportService } from './support.service.js';

describe('SupportService', () => {
  let tools: {
    getOrderContext: ReturnType<typeof vi.fn>;
    listMyOrders: ReturnType<typeof vi.fn>;
    getOrderTimeline: ReturnType<typeof vi.fn>;
    getDispatchAttempts: ReturnType<typeof vi.fn>;
    getEta: ReturnType<typeof vi.fn>;
    getRiderLastSeen: ReturnType<typeof vi.fn>;
    getAdminActiveOrdersWithContext: ReturnType<typeof vi.fn>;
  };
  let groq: { explain: ReturnType<typeof vi.fn> };
  let service: SupportService;

  beforeEach(() => {
    tools = {
      getOrderContext: vi.fn(),
      listMyOrders: vi.fn(),
      getOrderTimeline: vi.fn(),
      getDispatchAttempts: vi.fn(),
      getEta: vi.fn(),
      getRiderLastSeen: vi.fn(),
      getAdminActiveOrdersWithContext: vi.fn(),
    };
    groq = {
      explain: vi.fn(),
    };
    service = new SupportService(
      tools as any,
      new DelayClassifierService(),
      groq as any,
    );
  });

  it('uses Groq explanation when available and includes verified facts', async () => {
    tools.getOrderContext.mockResolvedValue({
      id: 'order-1',
      status: 'READY',
      total: '450.00',
      paymentStatus: 'SUCCEEDED',
      estimatedReadyAt: null,
      activeRiderId: null,
      assignments: [],
    });
    tools.listMyOrders.mockResolvedValue([{ id: 'order-1', status: 'READY' }]);
    tools.getOrderTimeline.mockResolvedValue([{ toStatus: 'READY' }]);
    tools.getDispatchAttempts.mockResolvedValue([
      { id: 'off-1', status: 'EXPIRED' },
    ]);
    tools.getEta.mockResolvedValue(null);
    tools.getRiderLastSeen.mockResolvedValue(null);
    groq.explain.mockResolvedValue(
      'Previous rider offers expired; we are finding another rider.',
    );

    const res = await service.answerCustomer(
      'user-1',
      'order-1',
      'Why is it delayed?',
    );

    expect(res.source).toBe('groq');
    expect(res.facts.delayReason).toBe('OFFER_TIMEOUTS');
    expect(res.answer).toContain('Previous rider offers expired');
    expect(groq.explain).toHaveBeenCalledOnce();
  });

  it('falls back to deterministic template when Groq returns null', async () => {
    tools.getOrderContext.mockResolvedValue({
      id: 'order-2',
      status: 'PICKED_UP',
      total: '200.00',
      paymentStatus: 'SUCCEEDED',
      estimatedReadyAt: null,
      activeRiderId: 'rider-1',
      assignments: [{ riderId: 'rider-1', status: 'ACTIVE' }],
    });
    tools.listMyOrders.mockResolvedValue([]);
    tools.getOrderTimeline.mockResolvedValue([{ toStatus: 'READY' }]);
    tools.getDispatchAttempts.mockResolvedValue([]);
    tools.getEta.mockResolvedValue({
      minutes: 8,
      estimatedDeliveryAt: '2026-12-26T12:10:00.000Z',
    });
    tools.getRiderLastSeen.mockResolvedValue(new Date());
    groq.explain.mockResolvedValue(null);

    const res = await service.answerCustomer(
      'user-1',
      'order-2',
      'Where is my order?',
    );

    expect(res.source).toBe('template');
    expect(res.facts.delayReason).toBe('RIDER_EN_ROUTE');
    expect(res.answer).toContain('approximately 8 minutes');
  });

  it('aggregates delay counts for admin without exposing customer data', async () => {
    tools.getAdminActiveOrdersWithContext.mockResolvedValue([
      {
        order: { id: 'o1', status: 'PENDING_PAYMENT', paymentStatus: 'PENDING' },
        timeline: [],
        attempts: [],
        riderLastSeen: null,
      },
      {
        order: {
          id: 'o2',
          status: 'PICKED_UP',
          paymentStatus: 'SUCCEEDED',
          assignments: [{ status: 'ACTIVE' }],
        },
        timeline: [{ toStatus: 'READY' }],
        attempts: [],
        riderLastSeen: new Date(),
      },
    ]);

    const summary = await service.getAdminDelays();

    expect(summary.totalOrders).toBe(2);
    expect(summary.delays.PAYMENT_PENDING).toBe(1);
    expect(summary.delays.RIDER_EN_ROUTE).toBe(1);
  });
});
