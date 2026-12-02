import { Injectable, type NestMiddleware } from '@nestjs/common';
import { Header } from '@officialjwise/property-booking-contracts';
import type { NextFunction, Request, Response } from 'express';
import { newCorrelationId, runWithContext } from './request-context';

const CORRELATION_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Establishes the request context before anything else runs, so every log
 * line, audit event and error response for this request carries the same id.
 *
 * An inbound id is accepted only if it looks like an id. Echoing arbitrary
 * client input into logs and response headers is a log-injection vector.
 */
export function correlationMiddleware(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  const inbound = request.header(Header.CorrelationId);
  const correlationId = inbound && CORRELATION_PATTERN.test(inbound) ? inbound : newCorrelationId();

  response.setHeader(Header.CorrelationId, correlationId);
  runWithContext({ correlationId, sourceIp: request.ip }, () => {
    next();
  });
}

/**
 * Nest wrapper around the same function. The application registers the plain
 * function with `app.use()` so it runs before the logger's own middleware;
 * this class exists for tests and for anywhere Nest's middleware consumer is
 * the more natural fit.
 */
@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(request: Request, response: Response, next: NextFunction): void {
    correlationMiddleware(request, response, next);
  }
}
