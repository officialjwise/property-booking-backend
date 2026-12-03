import { SetMetadata, applyDecorators } from '@nestjs/common';
import { ApiHeader, ApiResponse } from '@nestjs/swagger';
import { Header } from '@officialjwise/property-booking-contracts';
import { ApiErrorResponseDto } from '../http/openapi';

export const IDEMPOTENT_KEY = 'pmtp:idempotent';

/**
 * Marks a route as requiring `Idempotency-Key`.
 *
 * Put this on every mutation with money or inventory effects: booking holds,
 * bookings, payment intents, refunds, payouts, amendments. PLT-013.
 */
export const Idempotent = (): MethodDecorator => SetMetadata(IDEMPOTENT_KEY, true);

/**
 * `@Idempotent()` with its OpenAPI description: the header is required, and
 * the three ways a key is refused are documented on the route.
 */
export function IdempotentRoute(): MethodDecorator {
  return applyDecorators(
    Idempotent(),
    ApiHeader({
      name: Header.IdempotencyKey,
      required: true,
      description:
        '8 to 255 characters of A-Z, a-z, 0-9, hyphen or underscore. A retry with the same key and ' +
        'body returns the first response, marked `x-idempotent-replay: true`, and does nothing again.',
    }),
    ApiResponse({
      status: 400,
      description: 'IDEMPOTENCY_KEY_REQUIRED: the header is missing or malformed',
      type: ApiErrorResponseDto,
    }),
    ApiResponse({
      status: 409,
      description:
        'IDEMPOTENCY_KEY_CONFLICT: the key was used with a different body; ' +
        'IDEMPOTENT_REQUEST_IN_PROGRESS: the first request with it has not finished',
      type: ApiErrorResponseDto,
    }),
  );
}
