import { describe, expect, it, vi } from 'vitest';
import { EtaService } from '../tracking/eta.service.js';
import { SurgeService } from './surge.service.js';

describe('SurgeService', () => {
  const etaService = new EtaService();

  it('computes surge levels based on demand-to-supply ratio', () => {
    const service = new SurgeService({} as any, {} as any, etaService);

    expect(service.computeMultiplier(2, 4)).toEqual({
      ratio: 0.5,
      multiplier: 1.0,
      level: 'NORMAL',
    });
    expect(service.computeMultiplier(3, 2)).toEqual({
      ratio: 1.5,
      multiplier: 1.25,
      level: 'MODERATE',
    });
    expect(service.computeMultiplier(5, 2)).toEqual({
      ratio: 2.5,
      multiplier: 1.5,
      level: 'HIGH',
    });
    expect(service.computeMultiplier(9, 2)).toEqual({
      ratio: 4.5,
      multiplier: 2.0,
      level: 'EXTREME',
    });
  });

  it('counts nearby unassigned orders and available riders in getSurgeInfo', async () => {
    const prisma = {
      order: {
        findMany: vi.fn().mockResolvedValue([
          { restaurant: { latitude: 19.998, longitude: 73.79 } }, // nearby
          { restaurant: { latitude: 19.999, longitude: 73.791 } }, // nearby
          { restaurant: { latitude: 21.0, longitude: 75.0 } }, // far (> 5km)
        ]),
      },
    };
    const riderSearch = {
      findNearestAtRadius: vi
        .fn()
        .mockResolvedValue([{ riderId: 'r1', load: 0, capacity: 2 }]),
    };

    const service = new SurgeService(
      prisma as any,
      riderSearch as any,
      etaService,
    );

    const info = await service.getSurgeInfo(19.9975, 73.7898);

    expect(info.demand).toBe(2);
    expect(info.supply).toBe(1);
    expect(info.multiplier).toBe(1.5);
    expect(info.level).toBe('HIGH');
  });
});
