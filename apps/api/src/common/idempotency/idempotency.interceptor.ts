import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, Header } from '@officialjwise/property-booking-contracts';
import type { Request, Response } from 'express';
import { of, tap, throwError, type Observable } from 'rxjs';
import { catchError } from 'rxjs/operators';
import { getContext } from '../correlation/request-context';
import { AppError } from '../errors/app-error';
import { IDEMPOTENT_KEY } from './idempotent.decorator';
import { IdempotencyService } from './idempotency.service';

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,255}$/;

/**
 * Enforces `Idempotency-Key` on routes marked `@Idempotent()`.
 *
 * On a first call it claims the key, lets the handler run and stores the
 * response. On a repeat with the same body it returns the stored response
 * without touching the handler, so a client that retries after a timeout
 * cannot create a second booking or a second charge.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly idempotency: IdempotencyService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const required = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();

    const key = request.header(Header.IdempotencyKey);
    if (!key) {
      throw new AppError(
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'This operation requires an Idempotency-Key header.',
      );
    }
    if (!KEY_PATTERN.test(key)) {
      throw new AppError(
        ErrorCode.IDEMPOTENCY_KEY_REQUIRED,
        'Idempotency-Key must be 8 to 255 characters of A-Z, a-z, 0-9, hyphen or underscore.',
      );
    }

    const claim = await this.idempotency.claim({
      key,
      endpoint: `${request.method} ${routeOf(context, request)}`,
      subjectId: subjectOf(request),
      requestDigest: this.idempotency.digest(request.body),
    });

    if (claim.outcome === 'replay') {
      response.status(claim.replayStatus ?? 200);
      response.setHeader('x-idempotent-replay', 'true');
      return of(claim.replayBody);
    }

    return next.handle().pipe(
      tap((body: unknown) => {
        void this.idempotency.complete(claim.recordId, response.statusCode, body);
      }),
      catchError((error: unknown) => {
        // A failed attempt must not be replayed as a result. Free the key.
        void this.idempotency.release(claim.recordId);
        return throwError(() => error);
      }),
    );
  }
}

function routeOf(context: ExecutionContext, request: Request): string {
  const route = (request as { route?: { path?: string } }).route?.path;
  return route ?? `${context.getClass().name}.${context.getHandler().name}`;
}

/**
 * Keys are scoped to the caller. Falling back to the address keeps anonymous
 * callers from sharing a key space, which would let one client replay
 * another's response.
 */
function subjectOf(request: Request): string {
  const context = getContext();
  return context?.userId ?? context?.partnerId ?? `anon:${request.ip ?? 'unknown'}`;
}
