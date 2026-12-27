import { describe, expect, it, vi } from 'vitest';
import { EtaService } from '../tracking/eta.service.js';
import { BatchingService } from './batching.service.js';

describe('BatchingService', () => {
  const etaService = new EtaService();

  it('favours a rider with 1 active order whose pickup and drop are close', async () => {
    const prisma = {
      assignment: {
        findMany: vi.fn().mockResolvedValue([
          {
            riderId: 'rider-batched',
            order: {
              id: 'order-active',
              deliveryLat: 20.0155,
              deliveryLng: 73.8105,
              restaurant: { latitude: 19.998, longitude: 73.79 },
            },
          },
        ]),
      },
    };

    const batching = new BatchingService(prisma as any, etaService);

    const ranked = await batching.rankCandidates(
      {
        id: 'order-new',
        restaurant: { lat: 19.9975, lng: 73.7898 },
        deliveryLat: 20.015,
        deliveryLng: 73.81,
      },
      [
        { riderId: 'rider-idle', load: 0, capacity: 2, distanceKm: 0.5 },
        { riderId: 'rider-batched', load: 1, capacity: 2, distanceKm: 1.2 },
      ],
      1.0,
    );

    expect(ranked[0].riderId).toBe('rider-batched');
  });

  it('does not favour a rider with 1 active order when pickup is far away', async () => {
    const prisma = {
      assignment: {
        findMany: vi.fn().mockResolvedValue([
          {
            riderId: 'rider-far-active',
            order: {
              id: 'order-active',
              deliveryLat: 20.015,
              deliveryLng: 73.81,
              restaurant: { latitude: 20.1, longitude: 73.9 }, // > 10km away
            },
          },
        ]),
      },
    };

    const batching = new BatchingService(prisma as any, etaService);

    const ranked = await batching.rankCandidates(
      {
        id: 'order-new',
        restaurant: { lat: 19.9975, lng: 73.7898 },
        deliveryLat: 20.015,
        deliveryLng: 73.81,
      },
      [
        { riderId: 'rider-idle', load: 0, capacity: 2, distanceKm: 0.5 },
        { riderId: 'rider-far-active', load: 1, capacity: 2, distanceKm: 1.2 },
      ],
      1.0,
    );

    expect(ranked[0].riderId).toBe('rider-idle');
  });

  it('orders pickup before drop and picks nearest unlocked stop', () => {
    const batching = new BatchingService({} as any, etaService);

    const stops = batching.orderStops(
      { lat: 19.995, lng: 73.788 },
      [
        {
          orderId: 'o1',
          status: 'PICKED_UP', // Already picked up -> only DROP remains
          pickup: { lat: 19.997, lng: 73.789 },
          drop: { lat: 20.02, lng: 73.82 },
        },
        {
          orderId: 'o2',
          status: 'ACCEPTED', // Needs PICKUP first, then DROP
          pickup: { lat: 19.998, lng: 73.79 },
          drop: { lat: 20.005, lng: 73.795 },
        },
      ],
    );

    expect(stops).toHaveLength(3);
    // Closest unlocked stop from rider is o2 PICKUP
    expect(stops[0]).toMatchObject({ sequence: 1, orderId: 'o2', type: 'PICKUP' });
    // Next closest unlocked stop is o2 DROP
    expect(stops[1]).toMatchObject({ sequence: 2, orderId: 'o2', type: 'DROP' });
    // Final stop is o1 DROP
    expect(stops[2]).toMatchObject({ sequence: 3, orderId: 'o1', type: 'DROP' });
  });
});
