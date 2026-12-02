import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

export const LoginAttemptOutcome = {
  /** Reserved before the throttle check, settled to one of the others after. */
  InProgress: 'in_progress',
  Succeeded: 'succeeded',
  MfaChallenged: 'mfa_challenged',
  InvalidCredentials: 'invalid_credentials',
  MfaFailed: 'mfa_failed',
  StepUpFailed: 'step_up_failed',
  Locked: 'locked',
  Throttled: 'throttled',
  Suspended: 'suspended',
} as const;
export type LoginAttemptOutcome = (typeof LoginAttemptOutcome)[keyof typeof LoginAttemptOutcome];

/**
 * Outcomes read when evaluating the throttle: the failures, plus attempts
 * still in progress. The throttle treats a recent in-progress attempt as in
 * flight and an old one as an abandoned guess; see `evaluateThrottle`.
 */
export const THROTTLE_RELEVANT_OUTCOMES: readonly LoginAttemptOutcome[] = [
  LoginAttemptOutcome.InProgress,
  LoginAttemptOutcome.InvalidCredentials,
  LoginAttemptOutcome.MfaFailed,
  LoginAttemptOutcome.StepUpFailed,
];

/** One sign-in attempt. ACC-015, ACC-016. */
@Entity({ name: 'login_attempts' })
export class LoginAttemptEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'attempted_at', type: 'timestamptz' })
  attemptedAt!: Date;

  /** A keyed digest of the normalised address, whether or not an account exists. */
  @Column({ name: 'identifier_digest', type: 'text' })
  identifierDigest!: string;

  @Column({ name: 'source_address', type: 'inet', nullable: true })
  sourceAddress!: string | null;

  /** Internal only, never used to vary the response. */
  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null;

  @Column({ type: 'text' })
  outcome!: LoginAttemptOutcome;
}
