import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { RiderSearchService } from '../riders/rider-search.service.js';
import { EtaService } from '../tracking/eta.service.js';

export type SurgeLevel = 'NORMAL' | 'MODERATE' | 'HIGH' | 'EXTREME';

export interface SurgeInfo {
  lat: number;
  lng: number;
  radiusKm: number;
  demand: number;
  supply: number;
  ratio: number;
  multiplier: number;
  level: SurgeLevel;
}

@Injectable()
export class SurgeService {
  private readonly SURGE_RADIUS_KM = 5;

  constructor(
    @Inject(PrismaService)
    private readonly prisma: PrismaService,
    @Inject(RiderSearchService)
    private readonly riderSearch: RiderSearchService,
    @Inject(EtaService)
    private readonly etaService: EtaService,
  ) {}

  computeMultiplier(demand: number, supply: number): {
    ratio: number;
    multiplier: number;
    level: SurgeLevel;
  } {
    const ratio = Number((demand / Math.max(supply, 1)).toFixed(2));

    if (ratio >= 3.0) {
      return { ratio, multiplier: 2.0, level: 'EXTREME' };
    }
    if (ratio >= 2.0) {
      return { ratio, multiplier: 1.5, level: 'HIGH' };
    }
    if (ratio >= 1.0) {
      return { ratio, multiplier: 1.25, level: 'MODERATE' };
    }

    return { ratio, multiplier: 1.0, level: 'NORMAL' };
  }

  async getSurgeInfo(lat: number, lng: number): Promise<SurgeInfo> {
    const [unassignedOrders, availableRiders] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          status: { in: ['PLACED', 'ACCEPTED', 'READY'] },
          assignments: {
            none: { status: 'ACTIVE' },
          },
        },
        select: {
          restaurant: {
            select: { latitude: true, longitude: true },
          },
        },
      }),
      this.riderSearch.findNearestAtRadius(lat, lng, this.SURGE_RADIUS_KM),
    ]);

    const demand = unassignedOrders.filter((order) => {
      if (
        order.restaurant.latitude == null ||
        order.restaurant.longitude == null
      ) {
        return false;
      }
      const dist = this.etaService.haversineDistance(
        { lat, lng },
        { lat: order.restaurant.latitude, lng: order.restaurant.longitude },
      );
      return dist <= this.SURGE_RADIUS_KM;
    }).length;

    const supply = availableRiders.length;
    const { ratio, multiplier, level } = this.computeMultiplier(demand, supply);

    return {
      lat,
      lng,
      radiusKm: this.SURGE_RADIUS_KM,
      demand,
      supply,
      ratio,
      multiplier,
      level,
    };
  }
}
