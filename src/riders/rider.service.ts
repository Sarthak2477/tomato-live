
import { Injectable } from '@nestjs/common';
import { RedisService } from '../infrastructure/redis/redis.service.js';
import { TrackingLocationService } from '../tracking/tracking-location.service.js';
import type { RiderLocation } from '../tracking/tracking.types.js';
import { UpdateLocationDto } from './dto/update-location.dto.js';

@Injectable()
export class RiderLocationService {
  constructor(
    private readonly redis: RedisService,
    private readonly trackingLocation: TrackingLocationService,
  ) {}

  async getLocation(riderId: string): Promise<RiderLocation | null> {
    const [coords, lastSeenScore] = await Promise.all([
      this.redis.client.hmget(`rider:${riderId}:state`, 'lat', 'lng'),
      this.redis.client.zscore('riders:last_seen', riderId),
    ]);

    const [latStr, lngStr] = coords;
    if (!latStr || !lngStr || !lastSeenScore) {
      return null;
    }

    const lat = Number(latStr);
    const lng = Number(lngStr);
    const lastSeenSec = Number(lastSeenScore);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      !Number.isFinite(lastSeenSec)
    ) {
      return null;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec - lastSeenSec > 60) {
      return null;
    }

    return {
      lat,
      lng,
      updatedAt: new Date(lastSeenSec * 1000).toISOString(),
    };
  }

  async updateLocation(
    riderId: string,
    dto: UpdateLocationDto,
  ) {
    const now = Math.floor(Date.now() / 1000);

    const stateKey = `rider:${riderId}:state`;

    const pipeline = this.redis.client.pipeline();

    // 1. Update geographical coordinates.
    pipeline.geoadd(
      'riders:locations',
      dto.lng,
      dto.lat,
      riderId,
    );

    // 2. Update last ping timestamp.
    pipeline.zadd(
      'riders:last_seen',
      now,
      riderId,
    );

    // 3. Update location fields in rider state.
    pipeline.hset(
      stateKey,
      'lat', dto.lat,
      'lng', dto.lng,
    );

    // 4. Expire rider state if pings stop.
    pipeline.expire(stateKey, 120);

    const results = await pipeline.exec();

    if (!results) {
      throw new Error('Redis pipeline returned null');
    }

    for (const [error] of results) {
      if (error) {
        throw error;
      }
    }

    await this.trackingLocation.publishRiderLocation(
      riderId,
      dto.lat,
      dto.lng,
    );

    return {
      success: true,
      rider_id: riderId,
      lat: dto.lat,
      lng: dto.lng,
      last_seen: now,
    };
  }
}
