import {
  Catch,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import {
  ErrorCode,
  Header,
  asIsoDateTime,
  type ApiErrorBody,
  type ApiErrorDetail,
} from '@officialjwise/property-booking-contracts';
import type { Request, Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { getCorrelationId } from '../correlation/request-context';
import { AppError } from './app-error';

/**
 * The single place an error becomes a response.
 *
 * Three rules, and they are the reason this filter exists rather than letting
 * Nest's default handler run:
 *
 *  1. One body shape for every failure, with a stable machine-readable code.
 *  2. Nothing internal escapes: no stack trace, no SQL, no constraint name,
 *     no entity id the caller is not entitled to see.
 *  3. Everything is logged with the correlation id, at a level that matches
 *     who is at fault: client mistakes are `info`, our mistakes are `error`.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();
    const correlationId = getCorrelationId();

    const normalised = this.normalise(exception);

    const body: ApiErrorBody = {
      error: {
        code: normalised.code,
        message: normalised.message,
        ...(normalised.details ? { details: normalised.details } : {}),
        correlationId,
        timestamp: asIsoDateTime(new Date()),
        ...(normalised.unmetConditions ? { unmetConditions: normalised.unmetConditions } : {}),
        ...(normalised.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: normalised.retryAfterSeconds }
          : {}),
      },
    };

    if (normalised.retryAfterSeconds !== undefined) {
      response.setHeader(Header.RetryAfter, String(normalised.retryAfterSeconds));
    }

    this.log(normalised, exception, request, correlationId);

    if (response.headersSent) {
      return;
    }
    response.status(normalised.httpStatus).json(body);
  }

  private normalise(exception: unknown): NormalisedError {
    if (AppError.isAppError(exception)) {
      return {
        code: exception.code,
        httpStatus: exception.httpStatus,
        message: exception.message,
        details: exception.details,
        unmetConditions: exception.unmetConditions,
        retryAfterSeconds: exception.retryAfterSeconds,
        isClientFault: exception.httpStatus < 500,
      };
    }

    if (exception instanceof QueryFailedError) {
      const driverError: unknown = exception.driverError;
      const driverCode =
        typeof driverError === 'object' && driverError !== null && 'code' in driverError
          ? String(driverError.code)
          : undefined;
      const constraint =
        typeof driverError === 'object' && driverError !== null && 'constraint' in driverError
          ? String(driverError.constraint)
          : undefined;
      return this.fromDatabaseError(driverCode, constraint);
    }

    if (exception instanceof HttpException) {
      return this.fromHttpException(exception);
    }

    return {
      code: ErrorCode.INTERNAL_ERROR,
      httpStatus: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Something went wrong on our side.',
      isClientFault: false,
    };
  }

  /**
   * A database constraint firing is the system working as designed: the
   * constraint is the invariant. Translate the few that are reachable by a
   * legitimate request and treat the rest as internal, because a leaked
   * constraint name tells an attacker about the schema.
   */
  private fromDatabaseError(
    driverCode: string | undefined,
    constraint: string | undefined,
  ): NormalisedError {
    // A person's calendar, not inventory: the use-case maps it, and this is
    // the backstop should one ever reach here unmapped (TRK-008).
    if (driverCode === '23P01' && constraint === 'viewing_assignments_no_overlap') {
      return {
        code: ErrorCode.ATTENDEE_UNAVAILABLE,
        httpStatus: HttpStatus.CONFLICT,
        message: 'That person is already attending a viewing at that time.',
        isClientFault: true,
      };
    }
    // INV-C: the database refuses a position for a session that is not live.
    if (driverCode === '23514' && constraint === 'tracking_samples_session_live') {
      return {
        code: ErrorCode.TRACKING_SESSION_TERMINATED,
        httpStatus: HttpStatus.GONE,
        message: 'This session is not sharing a location.',
        isClientFault: true,
      };
    }
    switch (driverCode) {
      case '23505': // unique_violation
        return {
          code: ErrorCode.CONFLICT,
          httpStatus: HttpStatus.CONFLICT,
          message: 'That record already exists.',
          isClientFault: true,
        };
      case '23P01': // exclusion_violation: overlapping inventory. INV-A.
        return {
          code: ErrorCode.UNIT_UNAVAILABLE,
          httpStatus: HttpStatus.CONFLICT,
          message: 'Those dates are no longer available.',
          isClientFault: true,
        };
      case '23503': // foreign_key_violation
        return {
          code: ErrorCode.CONFLICT,
          httpStatus: HttpStatus.CONFLICT,
          message: 'A referenced record is missing or still in use.',
          isClientFault: true,
        };
      case '23514': // check_violation
        return {
          code: ErrorCode.CONFLICT,
          httpStatus: HttpStatus.CONFLICT,
          message: 'That change would break a data rule.',
          isClientFault: true,
        };
      case '40001': // serialization_failure
      case '40P01': // deadlock_detected
        return {
          code: ErrorCode.CONFLICT,
          httpStatus: HttpStatus.CONFLICT,
          message: 'The request conflicted with another. Retry it.',
          isClientFault: true,
        };
      default:
        return {
          code: ErrorCode.INTERNAL_ERROR,
          httpStatus: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Something went wrong on our side.',
          isClientFault: false,
        };
    }
  }

  private fromHttpException(exception: HttpException): NormalisedError {
    const status = exception.getStatus();
    const payload = exception.getResponse();
    const code = CODE_BY_STATUS[status] ?? ErrorCode.INTERNAL_ERROR;

    let message = exception.message;
    let details: readonly ApiErrorDetail[] | undefined;

    if (typeof payload === 'object' && payload !== null) {
      const record = payload as Record<string, unknown>;
      if (typeof record.message === 'string') {
        message = record.message;
      }
      if (Array.isArray(record.details)) {
        details = record.details as ApiErrorDetail[];
      }
    }

    return {
      code,
      httpStatus: status,
      message: status >= 500 ? 'Something went wrong on our side.' : message,
      details,
      isClientFault: status < 500,
    };
  }

  private log(
    normalised: NormalisedError,
    exception: unknown,
    request: Request,
    correlationId: string,
  ): void {
    const where = `${request.method} ${request.url.split('?')[0] ?? request.url}`;
    const summary = `${normalised.code} ${where} [${correlationId}]`;

    if (normalised.isClientFault) {
      this.logger.log(summary);
      return;
    }

    const stack = exception instanceof Error ? exception.stack : undefined;
    this.logger.error(summary, this.config.isProduction ? undefined : stack);
  }
}

interface NormalisedError {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly message: string;
  readonly details?: readonly ApiErrorDetail[];
  readonly unmetConditions?: readonly string[];
  readonly retryAfterSeconds?: number;
  readonly isClientFault: boolean;
}

const CODE_BY_STATUS: Readonly<Record<number, ErrorCode>> = {
  400: ErrorCode.VALIDATION_FAILED,
  401: ErrorCode.UNAUTHENTICATED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  405: ErrorCode.METHOD_NOT_ALLOWED,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  415: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
  422: ErrorCode.VALIDATION_FAILED,
  429: ErrorCode.RATE_LIMITED,
  500: ErrorCode.INTERNAL_ERROR,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};
