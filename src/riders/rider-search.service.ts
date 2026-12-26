
import { Injectable } from '@nestjs/common';
import { RedisService } from '../infrastructure/redis/redis.service.js';

interface AvailableRider {
  riderId: string;
  load: number;
  capacity: number;
}

@Injectable()
export class RiderSearchService {
  constructor(
    private readonly redis: RedisService,
  ) {}

  async findNearest(
    lat: number,
    lng: number,
  ): Promise<AvailableRider[]> {
    const now = Math.floor(Date.now() / 1000);
    const cutoff = now - 60;

    // Widen the search only if no available rider
    // is found at the current radius.
    const radii = [1, 2, 5, 10, 20];

    for (const radius of radii) {
      // GEOSEARCH returns riders in nearest-first order.
      const riderIds = (await this.redis.client.geosearch(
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

      if (riderIds.length === 0) {
        continue;
      }

      // Fetch freshness and capacity data in one pipeline.
      const pipeline = this.redis.client.pipeline();

      for (const riderId of riderIds) {
        pipeline.zscore(
          'riders:last_seen',
          riderId,
        );

        pipeline.hmget(
          `rider:${riderId}:state`,
          'load',
          'capacity',
        );
      }

      const results = await pipeline.exec();

      if (!results) continue;

      const available: AvailableRider[] = [];

      for (let i = 0; i < riderIds.length; i++) {
        const lastSeenResult = results[i * 2];
        const stateResult = results[i * 2 + 1];

        const lastSeen = Number(lastSeenResult[1]);

        // Drop missing or stale riders.
        if (
          lastSeenResult[0] ||
          !Number.isFinite(lastSeen) ||
          lastSeen <= 0 ||
          lastSeen < cutoff
        ) {
          continue;
        }

        const state = stateResult[1] as
          | [string | null, string | null]
          | null;

        if (!state || state.length !== 2) {
          continue;
        }

        const load = Number(state[0]);
        const capacity = Number(state[1]);

        // Ignore incomplete or invalid state.
        if (
          !Number.isInteger(load) ||
          !Number.isInteger(capacity) ||
          load < 0 ||
          capacity <= 0
        ) {
          continue;
        }

        // Only riders with free capacity are available.
        if (load < capacity) {
          available.push({
            riderId: riderIds[i],
            load,
            capacity,
          });
        }
      }

      // GEOSEARCH already sorted the riders by distance.
      // Preserve that ordering.
      if (available.length > 0) {
        return available;
      }
    }

    return [];
  }
}
