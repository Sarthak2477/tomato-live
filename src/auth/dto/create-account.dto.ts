import {
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Role } from '../../generated/prisma/enums.js';

export class CreateAccountDto {
  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8)
  password: string;

  @IsEnum(Role)
  role: Role;

  @ValidateIf((dto: CreateAccountDto) =>
    dto.role === Role.CUSTOMER || dto.role === Role.RESTAURANT,
  )
  @IsString()
  @IsNotEmpty()
  name?: string;

  @ValidateIf((dto: CreateAccountDto) => dto.role === Role.RESTAURANT)
  @IsString()
  @IsNotEmpty()
  address?: string;

  @ValidateIf((dto: CreateAccountDto) => dto.role === Role.RESTAURANT)
  @IsOptional()
  @IsNumber()
  latitude?: number;

  @ValidateIf((dto: CreateAccountDto) => dto.role === Role.RESTAURANT)
  @IsOptional()
  @IsNumber()
  longitude?: number;

  @ValidateIf((dto: CreateAccountDto) => dto.role === Role.RIDER)
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity?: number;
}