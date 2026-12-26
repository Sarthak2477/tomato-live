import {
  Body,
  Controller,
  ForbiddenException,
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

@Controller('riders')
export class RidersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly locationService: RiderLocationService,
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
}
