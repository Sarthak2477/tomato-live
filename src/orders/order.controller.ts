import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Headers,
  Req,
  UseGuards,
} from '@nestjs/common';

import { OrdersService } from './order.service.js';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { OrderStatus } from '../generated/prisma/client.js';

@Controller('orders')
@UseGuards(JwtAuthGuard)
export class OrdersController {
  constructor(
    private readonly ordersService: OrdersService,
  ) {}

  @Post()
  create(
    @Headers('idempotency-key') key: string,
    @Body() dto: CreateOrderDto,
    @Req() req: any,
  ) {
    return this.ordersService.createOrder(
      req.user.sub,
      key,
      dto,
    );
  }

  @Get(':id')
  getOrder(
    @Param('id') id: string,
    @Req() req: any,
  ) {
    return this.ordersService.getOrder(id, req.user);
  }

  @Post(':id/status')
  updateStatus(
    @Param('id') id: string,
    @Body('status') status: OrderStatus,
    @Req() req: any,
  ) {
    return this.ordersService.updateStatus(
      id,
      status,
      req.user.sub,
    );
  }
}