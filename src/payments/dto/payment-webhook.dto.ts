import {
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class PaymentWebhookDataDto {
  @IsUUID()
  order_id: string;

  @IsInt()
  @Min(0)
  amount: number;
}

export class PaymentWebhookDto {
  @IsString()
  id: string;

  @IsIn(['payment.succeeded'])
  type: string;

  @ValidateNested()
  @Type(() => PaymentWebhookDataDto)
  data: PaymentWebhookDataDto;
}