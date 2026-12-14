import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** Who a public request comes from, as far as counting an advertising impression once needs. */
export interface RequestViewer {
  readonly address: string | null;
  readonly userAgent: string | null;
}

/**
 * The address and user agent of a public request (ADS-015). The address is
 * Express's, under `trust proxy`, so behind the load balancer it is the
 * client's. Neither is stored as given: advertising keeps only a keyed
 * digest of the two that changes every day.
 */
export const RequestViewerOf = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestViewer => {
    const request = context.switchToHttp().getRequest<Request>();
    const userAgent = request.headers['user-agent'];
    return {
      address: request.ip ?? null,
      userAgent: typeof userAgent === 'string' && userAgent.length > 0 ? userAgent : null,
    };
  },
);
