import { IsEnum, IsInt, IsOptional, Min } from 'class-validator';
import { OrderStatus } from '../../generated/prisma/enums.js';

export class UpdateOrderStatusDto {
  @IsEnum(OrderStatus)
  status: OrderStatus;

  @IsOptional()
  @IsInt()
  @Min(0)
  estimatedPrepMinutes?: number;
}
