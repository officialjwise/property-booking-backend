import { ApiProperty } from '@nestjs/swagger';
import {
  HealthStatus,
  type BuildInfoResponse,
  type DependencyHealth,
  type LivenessResponse,
  type ReadinessResponse,
} from '@officialjwise/property-booking-contracts';

/**
 * Response shapes exist as classes only so Swagger can describe them. The
 * authoritative types live in the contracts package and these `implements`
 * clauses keep the two from drifting: change the contract and this stops
 * compiling.
 */

export class LivenessResponseDto implements LivenessResponse {
  @ApiProperty({ enum: Object.values(HealthStatus), example: HealthStatus.Ok })
  status!: HealthStatus;

  @ApiProperty({ example: 1234, description: 'Seconds since the process started' })
  uptimeSeconds!: number;
}

export class DependencyHealthDto implements DependencyHealth {
  @ApiProperty({ example: 'postgres' })
  name!: string;

  @ApiProperty({ enum: Object.values(HealthStatus) })
  status!: HealthStatus;

  @ApiProperty({ required: false, example: 3 })
  latencyMs?: number;

  @ApiProperty({
    required: false,
    description: 'Safe to display. Never contains a connection string or credential.',
  })
  detail?: string;
}

export class ReadinessResponseDto implements ReadinessResponse {
  @ApiProperty({ enum: Object.values(HealthStatus) })
  status!: HealthStatus;

  @ApiProperty({ type: [DependencyHealthDto] })
  dependencies!: DependencyHealthDto[];

  @ApiProperty({ example: '2026-12-02T08:41:00.000Z' })
  checkedAt!: ReadinessResponse['checkedAt'];
}

export class BuildInfoResponseDto implements BuildInfoResponse {
  @ApiProperty({ example: 'property-booking-backend' })
  name!: string;

  @ApiProperty({ example: '0.1.0' })
  version!: string;

  @ApiProperty({ example: 'v1' })
  apiVersion!: string;

  @ApiProperty({ example: 'a1b2c3d' })
  commit!: string;

  @ApiProperty({ example: 'development' })
  environment!: string;

  @ApiProperty({ example: '2026-12-02T08:00:00.000Z' })
  startedAt!: BuildInfoResponse['startedAt'];
}
