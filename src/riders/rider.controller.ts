import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';

import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { RolesGuard } from '../common/guards/roles.guards.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { UpdateLocationDto } from './dto/update-location.dto.js';
import { RiderLocationService } from './rider.service.js';
import { BatchingService } from '../dispatch/batching.service.js';
import { DispatchService } from '../dispatch/dispatch.service.js';

@Controller('riders')
export class RidersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locationService: RiderLocationService,
    private readonly dispatchService: DispatchService,
    private readonly batchingService: BatchingService,
  ) {}

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('RIDER')
  @Post(':id/location')
  async updateLocation(
    @Param('id') riderId: string,
    @Req() req: { user: { sub: string } },
    @Body() dto: UpdateLocationDto,
  ) {
    const rider = await this.prisma.rider.findUnique({
      where: { id: riderId },
      select: { userId: true },
    });

    if (!rider || rider.userId !== req.user.sub) {
      throw new ForbiddenException(
        'You can only update your own rider location',
      );
    }

    return this.locationService.updateLocation(riderId, dto);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('RIDER')
  @Get(':id/offers')
  async getOffers(
    @Param('id') riderId: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.dispatchService.getRiderOffers(riderId, req.user.id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('RIDER')
  @Post(':id/offers/:offerId/accept')
  @HttpCode(HttpStatus.OK)
  async acceptOffer(
    @Param('id') riderId: string,
    @Param('offerId') offerId: string,
    @Req() req: { user: { id: string } },
  ) {
    return this.dispatchService.acceptOffer(
      riderId,
      offerId,
      req.user.id,
    );
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('RIDER')
  @Get(':id/route')
  async getRoute(
    @Param('id') riderId: string,
    @Req() req: { user: { id: string } },
  ) {
    const rider = await this.prisma.rider.findUnique({
      where: { id: riderId },
      select: { userId: true },
    });

    if (!rider || rider.userId !== req.user.id) {
      throw new ForbiddenException(
        'You can only view your own delivery route',
      );
    }

    const location = await this.locationService.getLocation(riderId);
    const stops = await this.batchingService.getRiderRoute(
      riderId,
      location ? { lat: location.lat, lng: location.lng } : null,
    );

    return {
      riderId,
      currentLocation: location,
      stops,
    };
  }
}
