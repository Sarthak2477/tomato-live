
import { Injectable } from '@nestjs/common';
import { RedisService } from '../infrastructure/redis/redis.service.js';

@Injectable()
export class RiderCleanupService {
  constructor(
    private readonly redis: RedisService,
  ) {}

  async removeStaleRiders() {
    const now = Math.floor(Date.now() / 1000);
    const cutoff = now - 60;

    // Find riders whose last ping is older than 60 seconds.
    const staleRiderIds =
      await this.redis.client.zrangebyscore(
        'riders:last_seen',
        '-inf',
        `(${cutoff}`,
      );

    if (staleRiderIds.length === 0) {
      return {
        removed: 0,
        rider_ids: [],
      };
    }

    // Lua script: atomically verify and remove stale riders.
    const script = `
      local cutoff = tonumber(ARGV[1])
      local removed = {}

      for i = 2, #ARGV do
        local riderId = ARGV[i]

        local score = redis.call(
          'ZSCORE',
          KEYS[1],
          riderId
        )

        if score and tonumber(score) < cutoff then
          redis.call('ZREM', KEYS[1], riderId)
          redis.call('ZREM', KEYS[2], riderId)
          redis.call('DEL', 'rider:' .. riderId .. ':state')

          table.insert(removed, riderId)
        end
      end

      return removed
    `;

    const removed = await this.redis.client.eval(
      script,
      2,
      'riders:last_seen',
      'riders:locations',
      cutoff,
      ...staleRiderIds,
    ) as string[];

    return {
      removed: removed.length,
      rider_ids: removed,
    };
  }
}
