import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuditAction, ErrorCode, Header } from '@officialjwise/property-booking-contracts';
import type { Request, Response } from 'express';
import { setContextIdentity } from '@/common/correlation/request-context';
import { AppError } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  ANONYMOUS,
  IS_PUBLIC_KEY,
  OPTIONAL_SESSION_KEY,
  attachSubject,
} from '@/modules/authorization/public';
import {
  AuthenticateAccessTokenUseCase,
  type AuthenticatedBearer,
} from '../application/sessions/authenticate-access-token.use-case';
import { peekTokenType } from '../domain/tokens';

/** Base64url segments separated by dots: the only characters a JWT contains. */
const BEARER = /^Bearer +([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i;

/** What viewing the site as a user may do: look (ADM-025, ADM-026). */
const READS = new Set(['GET', 'HEAD']);

/**
 * Global. Every route requires a valid access token unless it is marked
 * `@Public()`: the default is closed, and opening a route is a visible line in
 * its controller.
 *
 * A request carrying an impersonation token (ADM-025) is support's, wherever
 * it goes, public routes included: it is audited as support's, its response
 * says it is impersonated, and anything but a read is refused before a
 * handler runs.
 */
@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authenticate: AuthenticateAccessTokenUseCase,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return false; // no other transport is authenticated yet; refuse rather than guess
    }
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();

    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const optional = this.reflector.getAllAndOverride<boolean | undefined>(OPTIONAL_SESSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const header = request.headers.authorization?.trim() ?? '';
    const token = BEARER.exec(header)?.[1];

    if (isPublic && !(optional && header !== '')) {
      // A public route ignores a bearer, except an impersonation token that
      // still stands: the request is support's even where nobody is signed in.
      const impersonated = token ? await this.liveImpersonation(token) : null;
      if (impersonated) {
        await this.enterImpersonation(request, response, impersonated);
      }
      attachSubject(request, ANONYMOUS);
      return true;
    }

    if (!token) {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }

    const bearer = await this.authenticate.authenticateBearer(token);
    if (bearer.impersonation) {
      await this.enterImpersonation(request, response, bearer);
    } else {
      setContextIdentity({ userId: bearer.subject.userId });
    }
    attachSubject(request, bearer.subject);
    return true;
  }

  /** Null for anything but an impersonation token that still stands. Never throws. */
  private async liveImpersonation(token: string): Promise<AuthenticatedBearer | null> {
    if (peekTokenType(token) !== 'impersonation') {
      return null;
    }
    try {
      const bearer = await this.authenticate.authenticateBearer(token);
      return bearer.impersonation ? bearer : null;
    } catch {
      return null;
    }
  }

  private async enterImpersonation(
    request: Request,
    response: Response,
    bearer: AuthenticatedBearer,
  ): Promise<void> {
    const impersonation = bearer.impersonation;
    if (!impersonation) {
      return;
    }
    setContextIdentity({
      userId: impersonation.userId,
      impersonatorId: impersonation.staffUserId,
    });
    response.setHeader(Header.ImpersonationId, impersonation.id);
    response.setHeader(Header.ImpersonationExpiresAt, impersonation.expiresAt.toISOString());

    const refused = !READS.has(request.method.toUpperCase());
    // The route's pattern, never the URL: no query string and no body.
    const route = (request.route as { path?: unknown } | undefined)?.path;
    await this.audit.record({
      action: AuditAction.ImpersonationRequest,
      actorType: 'support',
      actorId: impersonation.staffUserId,
      targetType: 'user',
      targetId: impersonation.userId,
      metadata: {
        impersonationId: impersonation.id,
        method: request.method.toUpperCase(),
        route: typeof route === 'string' ? route : request.path,
        ...(refused ? { refused: true } : {}),
      },
    });
    if (refused) {
      throw new AppError(
        ErrorCode.IMPERSONATION_READ_ONLY,
        'Viewing the site as a user only reads. Nothing was changed.',
      );
    }
  }
}
