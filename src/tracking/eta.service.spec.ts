import { describe, expect, it } from 'vitest';
import { EtaService } from './eta.service.js';

describe('EtaService', () => {
  const etaService = new EtaService();

  const restaurant = { lat: 19.9975, lng: 73.7898 };
  const customer = { lat: 20.015, lng: 73.81 };
  const rider = { lat: 19.985, lng: 73.775 };

  it('computes zero distance for identical coordinates', () => {
    expect(etaService.haversineDistance(restaurant, restaurant)).toBe(0);
  });

  it('applies 1.3 road multiplier and 20 km/h default speed', () => {
    const distKm = etaService.haversineDistance(restaurant, customer);
    const expectedMinutes = ((distKm * 1.3) / 20) * 60;
    expect(etaService.travelMinutes(restaurant, customer)).toBeCloseTo(
      expectedMinutes,
      6,
    );
  });

  it('overlaps prep time and rider-to-restaurant travel using max() before pickup', () => {
    const rToC = etaService.travelMinutes(restaurant, customer);
    const riderToR = etaService.travelMinutes(rider, restaurant);

    // Case 1: remainingPrepMinutes is larger than riderToR
    const prepBottleneck = Math.ceil(riderToR) + 10;
    const resultPrep = etaService.calculate({
      rider,
      restaurant,
      customer,
      remainingPrepMinutes: prepBottleneck,
      isPickedUp: false,
    });
    expect(resultPrep.minutes).toBe(Math.ceil(prepBottleneck + rToC));

    // Case 2: riderToR is larger than remainingPrepMinutes
    const resultRider = etaService.calculate({
      rider,
      restaurant,
      customer,
      remainingPrepMinutes: 0,
      isPickedUp: false,
    });
    expect(resultRider.minutes).toBe(Math.ceil(riderToR + rToC));
  });

  it('uses only rider-to-customer travel time after pickup', () => {
    const riderToC = etaService.travelMinutes(rider, customer);
    const result = etaService.calculate({
      rider,
      restaurant,
      customer,
      remainingPrepMinutes: 15,
      isPickedUp: true,
    });

    expect(result.minutes).toBe(Math.ceil(riderToC));
    expect(result.breakdown?.remainingPrepMinutes).toBe(0);
  });

  it('returns RIDER_LOCATION_UNAVAILABLE when picked up without rider location', () => {
    const result = etaService.calculate({
      rider: null,
      restaurant,
      customer,
      remainingPrepMinutes: 0,
      isPickedUp: true,
    });

    expect(result).toEqual({
      minutes: null,
      estimatedDeliveryAt: null,
      reason: 'RIDER_LOCATION_UNAVAILABLE',
    });
  });
});
