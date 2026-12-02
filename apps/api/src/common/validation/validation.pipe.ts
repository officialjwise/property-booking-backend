import { ValidationPipe, type ValidationError } from '@nestjs/common';
import { ErrorCode, type ApiErrorDetail } from '@officialjwise/property-booking-contracts';
import { AppError } from '../errors/app-error';

/**
 * One validation pipe for the whole application.
 *
 * `whitelist` strips undeclared properties and `forbidNonWhitelisted` turns an
 * undeclared property into an error rather than a silent drop, because a client
 * sending `isAdmin: true` deserves a loud refusal, not a shrug.
 */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
    stopAtFirstError: false,
    validationError: { target: false, value: false },
    exceptionFactory: (errors: ValidationError[]) =>
      new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: flatten(errors),
      }),
  });
}

/** Flattens nested validation errors into `guests.adults` style paths. */
function flatten(errors: readonly ValidationError[], parentPath = ''): ApiErrorDetail[] {
  const details: ApiErrorDetail[] = [];

  for (const error of errors) {
    const path = parentPath ? `${parentPath}.${error.property}` : error.property;

    for (const [rule, message] of Object.entries(error.constraints ?? {})) {
      details.push({ field: path, rule, message });
    }

    if (error.children && error.children.length > 0) {
      details.push(...flatten(error.children, path));
    }
  }

  return details;
}
