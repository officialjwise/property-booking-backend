import {
  Injectable,
  SetMetadata,
  type CanActivate,
  type CustomDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, Header } from '@officialjwise/property-booking-contracts';
import type { Request } from 'express';
import { AppError } from '@/common/errors/app-error';

const PARTNER_SURFACE_KEY = 'pmtp:partner-surface';

/** Marks a controller or route as the partner surface: the only place a partner key is accepted. */
export const PartnerSurface = (): CustomDecorator => SetMetadata(PARTNER_SURFACE_KEY, true);

/**
 * INV-E2, PRT-014: a partner key reaches the partner surface and nothing
 * else. A request carrying `X-Partner-Key` to any other route is refused
 * `403 PARTNER_SURFACE_ONLY` before authentication, whatever else it
 * carries, so a partner can never be served a user's route, a public one
 * included, on its credential. It runs as a global guard, so a route added
 * later is covered without anyone remembering to.
 */
@Injectable()
export class PartnerSurfaceGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }
    const request = context.switchToHttp().getRequest<Request>();
    if (request.headers[Header.PartnerKey] === undefined) {
      return true;
    }
    const onSurface = this.reflector.getAllAndOverride<boolean | undefined>(PARTNER_SURFACE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (onSurface !== true) {
      throw new AppError(
        ErrorCode.PARTNER_SURFACE_ONLY,
        'A partner key is accepted on the partner surface alone.',
      );
    }
    return true;
  }
}
