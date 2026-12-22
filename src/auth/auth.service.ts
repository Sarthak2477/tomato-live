import {
  Injectable,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../infrastructure/database/prisma.service.js';
import { CreateAccountDto } from './dto/create-account.dto.js';
import * as bcrypt from 'bcrypt';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  async register(email: string, password: string) {
    const existing = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existing) {
      throw new ConflictException('Email already registered');
    }

    const passwordHash = await bcrypt.hash(password, 12);

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        role: 'CUSTOMER',
        customer: {
          create: {
            name: email.split('@')[0],
          },
        },
      },
    });

    return this.generateToken(user.id, user.role);
  }

  async createAccount(dto: CreateAccountDto) {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('Email already registered');
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        passwordHash,
        role: dto.role,
        customer:
          dto.role === 'CUSTOMER'
            ? { create: { name: dto.name! } }
            : undefined,
        restaurant:
          dto.role === 'RESTAURANT'
            ? {
                create: {
                  name: dto.name!,
                  address: dto.address!,
                  latitude: dto.latitude,
                  longitude: dto.longitude,
                },
              }
            : undefined,
        rider:
          dto.role === 'RIDER'
            ? { create: { capacity: dto.capacity } }
            : undefined,
      },
      select: {
        id: true,
        email: true,
        role: true,
      },
    });

    return user;
  }

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const valid = await bcrypt.compare(password, user.passwordHash);

    if (!valid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    return this.generateToken(user.id, user.role);
  }

  private generateToken(userId: string, role: string) {
    const accessToken = this.jwtService.sign({
      sub: userId,
      role,
    });

    return {
      access_token: accessToken,
      token_type: 'Bearer',
    };
  }
}