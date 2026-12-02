import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'pmtp:idempotent';

/**
 * Marks a route as requiring `Idempotency-Key`.
 *
 * Put this on every mutation with money or inventory effects: booking holds,
 * bookings, payment intents, refunds, payouts, amendments. PLT-013.
 */
export const Idempotent = (): MethodDecorator => SetMetadata(IDEMPOTENT_KEY, true);
