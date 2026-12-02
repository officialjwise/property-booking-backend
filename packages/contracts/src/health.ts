import type { IsoDateTime } from './common/branded';

export const HealthStatus = {
  Ok: 'ok',
  Degraded: 'degraded',
  Down: 'down',
} as const;
export type HealthStatus = (typeof HealthStatus)[keyof typeof HealthStatus];

export interface DependencyHealth {
  readonly name: string;
  readonly status: HealthStatus;
  readonly latencyMs?: number;
  /** Safe to show. Never carries a connection string or credential. */
  readonly detail?: string;
}

/** `GET /api/v1/health/live` - the process is up. No dependency checks. */
export interface LivenessResponse {
  readonly status: HealthStatus;
  readonly uptimeSeconds: number;
}

/** `GET /api/v1/health/ready` - every required dependency answered. */
export interface ReadinessResponse {
  readonly status: HealthStatus;
  readonly dependencies: readonly DependencyHealth[];
  readonly checkedAt: IsoDateTime;
}

/** `GET /api/v1/health/info` - what is actually deployed. */
export interface BuildInfoResponse {
  readonly name: string;
  readonly version: string;
  readonly apiVersion: string;
  readonly commit: string;
  readonly environment: string;
  readonly startedAt: IsoDateTime;
}
