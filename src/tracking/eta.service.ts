import { Injectable } from '@nestjs/common';
import type { EtaResult } from './tracking.types.js';

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface EtaInput {
  rider: Coordinates | null;
  restaurant: Coordinates;
  customer: Coordinates;
  remainingPrepMinutes: number;
  isPickedUp: boolean;
  speedKmh?: number;
}

@Injectable()
export class EtaService {
  private readonly DEFAULT_SPEED_KMH = 20;
  private readonly ROAD_MULTIPLIER = 1.3;

  haversineDistance(pointA: Coordinates, pointB: Coordinates): number {
    const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
    const earthRadiusKm = 6371;

    const lat1 = toRadians(pointA.lat);
    const lat2 = toRadians(pointB.lat);
    const deltaLat = toRadians(pointB.lat - pointA.lat);
    const deltaLng = toRadians(pointB.lng - pointA.lng);

    const a =
      Math.sin(deltaLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2;

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return earthRadiusKm * c;
  }

  travelMinutes(
    from: Coordinates,
    to: Coordinates,
    speedKmh = this.DEFAULT_SPEED_KMH,
  ): number {
    const distance = this.haversineDistance(from, to);
    const roadDistance = distance * this.ROAD_MULTIPLIER;
    return (roadDistance / speedKmh) * 60;
  }

  calculate(input: EtaInput): EtaResult {
    const speed = input.speedKmh || this.DEFAULT_SPEED_KMH;

    let totalMinutes: number;
    let riderToRestaurantMinutes: number | null = null;
    let restaurantToCustomerMinutes: number | null = null;

    if (input.isPickedUp) {
      if (!input.rider) {
        return {
          minutes: null,
          estimatedDeliveryAt: null,
          reason: 'RIDER_LOCATION_UNAVAILABLE',
        };
      }

      totalMinutes = this.travelMinutes(input.rider, input.customer, speed);
    } else {
      restaurantToCustomerMinutes = this.travelMinutes(
        input.restaurant,
        input.customer,
        speed,
      );

      if (input.rider) {
        riderToRestaurantMinutes = this.travelMinutes(
          input.rider,
          input.restaurant,
          speed,
        );
      }

      const preparationAndPickupMinutes = Math.max(
        input.remainingPrepMinutes,
        riderToRestaurantMinutes ?? 0,
      );

      totalMinutes = preparationAndPickupMinutes + restaurantToCustomerMinutes;
    }

    const minutes = Math.ceil(totalMinutes);

    return {
      minutes,
      estimatedDeliveryAt: new Date(
        Date.now() + minutes * 60_000,
      ).toISOString(),
      breakdown: {
        riderToRestaurantMinutes:
          riderToRestaurantMinutes === null
            ? null
            : Math.ceil(riderToRestaurantMinutes),
        restaurantToCustomerMinutes:
          restaurantToCustomerMinutes === null
            ? null
            : Math.ceil(restaurantToCustomerMinutes),
        remainingPrepMinutes: input.isPickedUp ? 0 : input.remainingPrepMinutes,
      },
    };
  }
}
