import {
  IsInt,
  IsNumber,
  IsOptional,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

class CoordinatesDto {
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat: number;

  @IsNumber()
  @Min(-180)
  @Max(180)
  lng: number;
}

export class CreateActorsDto {
  @IsInt()
  @Min(0)
  @Max(100)
  riders: number;

  @IsInt()
  @Min(0)
  @Max(100)
  restaurants: number;

  @IsInt()
  @Min(0)
  @Max(100)
  customers: number;

  @ValidateNested()
  @Type(() => CoordinatesDto)
  near: CoordinatesDto;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  rider_capacity?: number;
}

