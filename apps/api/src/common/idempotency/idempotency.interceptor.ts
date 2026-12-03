import {
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, Header } from '@officialjwise/property-booking-contracts';
import type { Request, Response } from 'express';
import { from, of, throwError, type Observable } from 'rxjs';
import { catchError, concatMap } from 'rxjs/operators';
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
  private readonly logger = new Logger(IdempotencyInterceptor.name);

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
      catchError((error: unknown) => {
        // A failed attempt must not be replayed as a result. Free the key.
        void this.idempotency.release(claim.recordId);
        return throwError(() => error);
      }),
      // After the handler's errors only: a result that could not be recorded
      // never frees the key for the handler to run twice.
      concatMap((body: unknown) => from(this.recorded(claim.recordId, response.statusCode, body))),
    );
  }

  /**
   * Records the result before the response leaves, so a client that retries
   * the moment it hears back is replayed, never told the first request is
   * still in progress. If the record cannot be written the key stays claimed
   * until it expires: a retry is refused as in progress, never run again.
   */
  private async recorded(recordId: string, status: number, body: unknown): Promise<unknown> {
    try {
      await this.idempotency.complete(recordId, status, body);
    } catch {
      this.logger.error(
        'Could not record an idempotent result; its key stays claimed until it expires',
      );
    }
    return body;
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
