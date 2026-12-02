import { ParseUUIDPipe } from '@nestjs/common';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { AppError } from '../errors/app-error';

/**
 * A path identifier that must be a UUID. Answers a malformed one with the
 * same `422 VALIDATION_FAILED` envelope as every other validation failure,
 * rather than Nest's default `400`.
 */
export function uuidParam(field: string): ParseUUIDPipe {
  return new ParseUUIDPipe({
    exceptionFactory: () =>
      new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: [{ field, rule: 'uuid', message: `${field} must be a UUID` }],
      }),
  });
}
