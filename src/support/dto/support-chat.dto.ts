import { IsString, IsUUID, MaxLength } from 'class-validator';

export class SupportChatDto {
  @IsUUID()
  orderId: string;

  @IsString()
  @MaxLength(1000)
  message: string;
}
