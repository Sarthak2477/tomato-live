import { Injectable } from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { CreateActorsDto } from './dto/create-actors.dto.js';

@Injectable()
export class EvalService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  async createActors(dto: CreateActorsDto) {
    const passwordHash = await bcrypt.hash(
      crypto.randomUUID(),
      10,
    );

    const result: {
      riders: { id: string; token: string; capacity: number }[];
      restaurants: { id: string; token: string }[];
      customers: { id: string; token: string }[];
    } = {
      riders: [],
      restaurants: [],
      customers: [],
    };

    // Create riders
    for (let i = 0; i < dto.riders; i++) {
      const location = generateNearbyLocation(
        dto.near.lat,
        dto.near.lng,
      );

      const user = await this.prisma.user.create({
        data: {
          email: `eval-rider-${crypto.randomUUID()}@tomato.test`,
          passwordHash,
          role: 'RIDER',
          rider: {
            create: {
              capacity: dto.rider_capacity ?? 2,
              status: 'ONLINE',
            },
          },
        },
        include: { rider: true },
      });

      // Insert initial rider location into Redis GEO here.
      // GEOADD riders:locations <lng> <lat> <riderId>
      // Also set rider:last_seen:<riderId>.

      result.riders.push({
        id: user.rider!.id,
        token: this.jwtService.sign({
          sub: user.id,
          role: 'RIDER',
        }),
        capacity: user.rider!.capacity,
      });
    }

    // Create restaurants
    for (let i = 0; i < dto.restaurants; i++) {
      const location = generateNearbyLocation(
        dto.near.lat,
        dto.near.lng,
      );

      const user = await this.prisma.user.create({
        data: {
          email: `eval-restaurant-${crypto.randomUUID()}@tomato.test`,
          passwordHash,
          role: 'RESTAURANT',
          restaurant: {
            create: {
              name: `Eval Restaurant ${i + 1}`,
              address: `Near ${location.lat}, ${location.lng}`,
              latitude: location.lat,
              longitude: location.lng,
            },
          },
        },
        include: { restaurant: true },
      });

      result.restaurants.push({
        id: user.restaurant!.id,
        token: this.jwtService.sign({
          sub: user.id,
          role: 'RESTAURANT',
        }),
      });
    }

    // Create customers
    for (let i = 0; i < dto.customers; i++) {
      const user = await this.prisma.user.create({
        data: {
          email: `eval-customer-${crypto.randomUUID()}@tomato.test`,
          passwordHash,
          role: 'CUSTOMER',
          customer: {
            create: {
              name: `Eval Customer ${i + 1}`,
            },
          },
        },
        include: { customer: true },
      });

      result.customers.push({
        id: user.customer!.id,
        token: this.jwtService.sign({
          sub: user.id,
          role: 'CUSTOMER',
        }),
      });
    }

    return result;
  }
}

function generateNearbyLocation(
  lat: number,
  lng: number,
  radiusKm = 3,
) {
  const distance = Math.sqrt(Math.random()) * radiusKm;
  const bearing = Math.random() * 2 * Math.PI;

  const latOffset = (distance * Math.cos(bearing)) / 111;
  const lngOffset =
    (distance * Math.sin(bearing)) /
    (111 * Math.cos((lat * Math.PI) / 180));

  return {
    lat: lat + latOffset,
    lng: lng + lngOffset,
  };
}