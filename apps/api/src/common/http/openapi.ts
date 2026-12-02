import { applyDecorators } from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiPropertyOptional, ApiResponse } from '@nestjs/swagger';
import {
  ErrorCode,
  type ApiErrorBody,
  type ApiErrorDetail,
  type IsoDateTime,
} from '@officialjwise/property-booking-contracts';

/* The error envelope, described for OpenAPI. The contract type is the source
   of truth; `implements` keeps these from drifting. */

export class ApiErrorDetailDto implements ApiErrorDetail {
  @ApiProperty({ example: 'password' })
  field!: string;

  @ApiProperty({ example: 'password_too_short' })
  rule!: string;

  @ApiProperty({ example: 'Use at least 12 characters.' })
  message!: string;
}

export class ApiErrorDto {
  @ApiProperty({ enum: Object.values(ErrorCode), example: ErrorCode.VALIDATION_FAILED })
  code!: ErrorCode;

  @ApiProperty({ description: 'For people. Switch on `code`, never on this.' })
  message!: string;

  @ApiPropertyOptional({ type: [ApiErrorDetailDto] })
  details?: ApiErrorDetailDto[];

  @ApiProperty({ example: '9f0c1f4a-2b7e-4c1d-8a3f-1b2c3d4e5f60' })
  correlationId!: string;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  timestamp!: IsoDateTime;

  @ApiPropertyOptional({ type: [String] })
  unmetConditions?: string[];

  @ApiPropertyOptional({ example: 30 })
  retryAfterSeconds?: number;
}

export class ApiErrorResponseDto implements ApiErrorBody {
  @ApiProperty({ type: ApiErrorDto })
  error!: ApiErrorDto;
}

/** Declares the error responses an operation can return, each with the envelope schema. */
export function ApiErrors(
  ...responses: ReadonlyArray<readonly [status: number, description: string]>
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ...responses.map(([status, description]) =>
      ApiResponse({ status, description, type: ApiErrorResponseDto }),
    ),
  );
}

/**
 * Documents an operation or controller that needs a signed-in session: the
 * bearer scheme, and the two ways a request without a usable one is answered.
 */
export function ApiSession(): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ApiBearerAuth('bearer'),
    ApiErrors([
      401,
      'UNAUTHENTICATED without a valid session; TOKEN_EXPIRED when the access token has expired and should be refreshed',
    ]),
  );
}
