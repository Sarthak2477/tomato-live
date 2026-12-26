import { UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TrackingSseGuard } from './tracking-sse.guard.js';

describe('TrackingSseGuard', () => {
  let jwtService: { verifyAsync: ReturnType<typeof vi.fn> };
  let guard: TrackingSseGuard;

  beforeEach(() => {
    jwtService = {
      verifyAsync: vi.fn(),
    };
    guard = new TrackingSseGuard(jwtService as any);
  });

  const makeContext = (request: any) =>
    ({
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    }) as any;

  it('authenticates via Authorization Bearer header', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'user-123',
      role: 'CUSTOMER',
    });
    const req: any = {
      headers: { authorization: 'Bearer valid-jwt' },
      query: {},
    };

    const allowed = await guard.canActivate(makeContext(req));

    expect(allowed).toBe(true);
    expect(jwtService.verifyAsync).toHaveBeenCalledWith('valid-jwt');
    expect(req.user).toEqual({
      id: 'user-123',
      sub: 'user-123',
      role: 'CUSTOMER',
    });
  });

  it('authenticates via access_token query parameter', async () => {
    jwtService.verifyAsync.mockResolvedValue({
      sub: 'user-456',
      role: 'CUSTOMER',
    });
    const req: any = {
      headers: {},
      query: { access_token: 'query-jwt' },
    };

    const allowed = await guard.canActivate(makeContext(req));

    expect(allowed).toBe(true);
    expect(jwtService.verifyAsync).toHaveBeenCalledWith('query-jwt');
    expect(req.user.id).toBe('user-456');
  });

  it('throws UnauthorizedException when token is missing', async () => {
    const req = { headers: {}, query: {} };
    await expect(guard.canActivate(makeContext(req))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('throws UnauthorizedException when token verification fails', async () => {
    jwtService.verifyAsync.mockRejectedValue(new Error('invalid'));
    const req = {
      headers: { authorization: 'Bearer bad-jwt' },
      query: {},
    };

    await expect(guard.canActivate(makeContext(req))).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
