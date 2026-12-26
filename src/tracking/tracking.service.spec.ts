import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EtaService } from './eta.service.js';
import { TrackingService } from './tracking.service.js';

describe('TrackingService', () => {
  let prisma: { order: { findUnique: ReturnType<typeof vi.fn> } };
  let riderLocation: { getLocation: ReturnType<typeof vi.fn> };
  let trackingLocation: { publishRiderLocation: ReturnType<typeof vi.fn> };
  let service: TrackingService;

  beforeEach(() => {
    prisma = {
      order: {
        findUnique: vi.fn(),
      },
    };
    riderLocation = {
      getLocation: vi.fn(),
    };
    trackingLocation = {
      publishRiderLocation: vi.fn(),
    };
    service = new TrackingService(
      prisma as any,
      new EtaService(),
      riderLocation as any,
      trackingLocation as any,
    );
  });

  it('throws NotFoundException when order does not exist', async () => {
    prisma.order.findUnique.mockResolvedValue(null);

    await expect(service.assertCanTrack('order-1', 'user-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('throws ForbiddenException when customer does not own the order', async () => {
    prisma.order.findUnique.mockResolvedValue({
      customer: { userId: 'user-other' },
    });

    await expect(service.assertCanTrack('order-1', 'user-1')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('returns snapshot with rider location and ETA for order owner', async () => {
    prisma.order.findUnique.mockResolvedValue({
      id: 'order-1',
      status: 'PICKED_UP',
      deliveryLat: 20.015,
      deliveryLng: 73.81,
      estimatedReadyAt: null,
      customer: { userId: 'user-1' },
      restaurant: { latitude: 19.9975, longitude: 73.7898 },
      assignments: [{ riderId: 'rider-1' }],
    });

    riderLocation.getLocation.mockResolvedValue({
      lat: 20.0,
      lng: 73.795,
      updatedAt: '2026-12-26T12:00:00.000Z',
    });

    const snapshot = await service.getSnapshot('order-1', 'user-1');

    expect(snapshot.type).toBe('snapshot');
    expect(snapshot.orderId).toBe('order-1');
    expect(snapshot.data.status).toBe('PICKED_UP');
    expect(snapshot.data.rider).toEqual({
      id: 'rider-1',
      location: {
        lat: 20.0,
        lng: 73.795,
        updatedAt: '2026-12-26T12:00:00.000Z',
      },
    });
    expect((snapshot.data.eta as { minutes: number }).minutes).toBeGreaterThan(
      0,
    );
  });
});
