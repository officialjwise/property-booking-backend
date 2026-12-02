import { Inject, Injectable } from '@nestjs/common';
import { validationFailed } from '@/common/errors/app-error';
import {
  PASSWORD_VIOLATION_MESSAGES,
  evaluatePasswordPolicy,
  type PasswordContext,
} from '../../domain/password-policy';
import {
  BREACHED_PASSWORD_CHECKER,
  PASSWORD_HASHER,
  type BreachedPasswordChecker,
  type PasswordHasher,
} from '../../domain/ports';

/**
 * Everything about choosing a new password, in one place. ACC-011, ACC-012.
 *
 * Registration, reset and change all go through `acceptNewPassword`, so the
 * policy, the breach check and the hashing parameters cannot drift between
 * the three.
 */
@Injectable()
export class PasswordPolicyService {
  constructor(
    @Inject(BREACHED_PASSWORD_CHECKER) private readonly breached: BreachedPasswordChecker,
    @Inject(PASSWORD_HASHER) private readonly hasher: PasswordHasher,
  ) {}

  /** Throws `VALIDATION_FAILED` naming every violation, so it can be fixed in one go. */
  assertAcceptable(password: string, context: PasswordContext, field = 'password'): void {
    const violations = evaluatePasswordPolicy(password, context, (candidate) =>
      this.breached.isBreached(candidate),
    );
    if (violations.length > 0) {
      throw validationFailed(
        violations.map((rule) => ({ field, rule, message: PASSWORD_VIOLATION_MESSAGES[rule] })),
      );
    }
  }

  /**
   * Checks a new password against the policy and returns its hash. Call it
   * before opening a transaction: hashing is deliberately slow, and no row
   * lock should be held while it runs.
   */
  async acceptNewPassword(
    password: string,
    context: PasswordContext,
    field = 'password',
  ): Promise<string> {
    this.assertAcceptable(password, context, field);
    return this.hasher.hash(password);
  }
}
