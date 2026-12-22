import {
  Controller,
  Post,
  Body,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EvalService } from './eval.service.js';
import { CreateActorsDto } from './dto/create-actors.dto.js';

@Controller('eval')
export class EvalController {
  constructor(
    private evalService: EvalService,
    private config: ConfigService,
  ) {}

  @Post('actors')
  async createActors(@Body() dto: CreateActorsDto) {
    if (
      this.config.get<string>('ENABLE_EVAL_HOOKS') !== 'true'
    ) {
      throw new ForbiddenException('Evaluation hooks disabled');
    }

    return this.evalService.createActors(dto);
  }
}