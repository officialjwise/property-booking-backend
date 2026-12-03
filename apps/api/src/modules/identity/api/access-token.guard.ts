import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { Request } from 'express';
import { setContextIdentity } from '@/common/correlation/request-context';
import { AppError } from '@/common/errors/app-error';
import {
  ANONYMOUS,
  IS_PUBLIC_KEY,
  OPTIONAL_SESSION_KEY,
  attachSubject,
} from '@/modules/authorization/public';
import { AuthenticateAccessTokenUseCase } from '../application/sessions/authenticate-access-token.use-case';

/** Base64url segments separated by dots: the only characters a JWT contains. */
const BEARER = /^Bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

/**
 * Global. Every route requires a valid access token unless it is marked
 * `@Public()`: the default is closed, and opening a route is a visible line in
 * its controller.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authenticate: AuthenticateAccessTokenUseCase,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return false; // no other transport is authenticated yet; refuse rather than guess
    }
    const request = context.switchToHttp().getRequest<Request>();

    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const optional = this.reflector.getAllAndOverride<boolean | undefined>(OPTIONAL_SESSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const header = request.headers.authorization?.trim() ?? '';
    if (isPublic && !(optional && header !== '')) {
      attachSubject(request, ANONYMOUS);
      return true;
    }

    const match = BEARER.exec(header);
    const token = match?.[1];
    if (!token) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }

    const subject = await this.authenticate.execute(token);
    attachSubject(request, subject);
    setContextIdentity({ userId: subject.userId });
    return true;
  }
}
