import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { RequestOrigin } from '../application/shared/request-origin';

/**
 * The address and user agent of the request, for throttling and the session
 * list. The address comes from Express's `trust proxy` handling, so behind the
 * load balancer it is the client's, not the balancer's.
 */
export const Origin = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestOrigin => {
    const request = context.switchToHttp().getRequest<Request>();
    const userAgent = request.headers['user-agent'];
    return {
      sourceAddress: request.ip ?? null,
      userAgent: typeof userAgent === 'string' && userAgent.length > 0 ? userAgent : null,
    };
  },
);
