
import { Inject, Injectable } from '@nestjs/common';
import { RedisService } from '../infrastructure/redis/redis.service.js';

interface AvailableRider {
  riderId: string;
  load: number;
  capacity: number;
}

@Injectable()
export class RiderSearchService {
  constructor(
    @Inject(RedisService)
    private readonly redis: RedisService,
  ) {}

  async findNearest(
    lat: number,
    lng: number,
  ): Promise<AvailableRider[]> {
    const radii = [1, 2, 5, 10, 20];

    for (const radius of radii) {
      const available = await this.findNearestAtRadius(
        lat,
        lng,
        radius,
      );

      if (available.length > 0) {
        return available;
      }
    }

    return [];
  }

  async findNearestAtRadius(
    lat: number,
    lng: number,
    radius: number,
    triedRiderIds: string[] = [],
  ): Promise<AvailableRider[]> {
    const now = Math.floor(Date.now() / 1000);
    const cutoff = now - 60;

    // GEOSEARCH returns rider IDs nearest-first; skip riders already offered
    // this order during the current dispatch round.
    const nearbyRiderIds = (await this.redis.client.geosearch(
      'riders:locations',
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      radius,
      'km',
      'ASC',
      'COUNT',
      100,
    )) as string[];
    const tried = new Set(triedRiderIds);
    const riderIds = nearbyRiderIds.filter(
      (riderId) => !tried.has(riderId),
    );

    if (riderIds.length === 0) {
      return [];
    }

    const pipeline = this.redis.client.pipeline();

    for (const riderId of riderIds) {
      pipeline.zscore('riders:last_seen', riderId);
      pipeline.hmget(`rider:${riderId}:state`, 'load', 'capacity');
    }

    const results = await pipeline.exec();
    if (!results) return [];

    const available: AvailableRider[] = [];

    for (let index = 0; index < riderIds.length; index++) {
      const lastSeenResult = results[index * 2];
      const stateResult = results[index * 2 + 1];

      if (!lastSeenResult || !stateResult || lastSeenResult[0] || stateResult[0]) {
        continue;
      }

      const lastSeen = Number(lastSeenResult[1]);
      if (
        !Number.isFinite(lastSeen) ||
        lastSeen <= 0 ||
        lastSeen < cutoff
      ) {
        continue;
      }

      const state = stateResult[1] as
        | [string | null, string | null]
        | null;
      if (!state || state.length !== 2) continue;

      const load = Number(state[0]);
      const capacity = Number(state[1]);
      if (
        !Number.isInteger(load) ||
        !Number.isInteger(capacity) ||
        load < 0 ||
        capacity <= 0 ||
        load >= capacity
      ) {
        continue;
      }

      available.push({ riderId: riderIds[index], load, capacity });
    }

    return available;
  }
}
