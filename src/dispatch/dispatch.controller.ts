import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SurgeService } from './surge.service.js';

@ApiTags('Dispatch')
@Controller('dispatch')
export class DispatchController {
  constructor(private readonly surgeService: SurgeService) {}

  @Get('surge')
  async getSurge(@Query('lat') latStr: string, @Query('lng') lngStr: string) {
    const lat = Number(latStr);
    const lng = Number(lngStr);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new BadRequestException('Valid lat and lng query parameters are required');
    }

    return this.surgeService.getSurgeInfo(lat, lng);
  }
}
