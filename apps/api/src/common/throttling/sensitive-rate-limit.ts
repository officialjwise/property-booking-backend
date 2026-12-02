import { SetMetadata, type CustomDecorator, type ExecutionContext } from '@nestjs/common';

const SENSITIVE_RATE_LIMIT_KEY = 'pmtp:sensitive-rate-limit';

/**
 * Applies the `sensitive` throttler (`AUTH_THROTTLE_LIMIT` requests per
 * window, per address) on top of the default one. For unauthenticated routes
 * that send email or test a credential: registration, sign-in, password
 * reset. A coarse request-rate brake against floods and email bombing; the
 * credential-specific lockout is separate and keyed on the identifier.
 */
export const SensitiveRateLimit = (): CustomDecorator =>
  SetMetadata(SENSITIVE_RATE_LIMIT_KEY, true);

export function isSensitiveRoute(context: ExecutionContext): boolean {
  return (
    Reflect.getMetadata(SENSITIVE_RATE_LIMIT_KEY, context.getHandler()) === true ||
    Reflect.getMetadata(SENSITIVE_RATE_LIMIT_KEY, context.getClass()) === true
  );
}
