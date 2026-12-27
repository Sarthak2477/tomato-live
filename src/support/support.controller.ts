import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard.js';
import { SupportChatDto } from './dto/support-chat.dto.js';
import { SupportService } from './support.service.js';

@ApiTags('Support')
@ApiBearerAuth()
@Controller('support')
@UseGuards(JwtAuthGuard)
export class SupportController {
  constructor(private readonly supportService: SupportService) {}

  @Post('chat')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async chat(
    @Req() req: { user: { sub: string } },
    @Body() dto: SupportChatDto,
  ) {
    const customerUserId = req.user.sub;
    return this.supportService.answerCustomer(
      customerUserId,
      dto.orderId,
      dto.message,
    );
  }

  @Post('ask')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async ask(
    @Req() req: { user: { sub: string } },
    @Body() dto: SupportChatDto,
  ) {
    const customerUserId = req.user.sub;
    return this.supportService.answerCustomer(
      customerUserId,
      dto.orderId,
      dto.message,
    );
  }
}
