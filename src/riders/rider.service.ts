
import { Injectable } from '@nestjs/common';
import { RedisService } from '../infrastructure/redis/redis.service.js';
import { UpdateLocationDto } from './dto/update-location.dto.js';

@Injectable()
export class RiderLocationService {
  constructor(
    private readonly redis: RedisService,
  ) {}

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

    return {
      success: true,
      rider_id: riderId,
      lat: dto.lat,
      lng: dto.lng,
      last_seen: now,
    };
  }
}
