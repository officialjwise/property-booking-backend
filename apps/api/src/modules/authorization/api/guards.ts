import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, type PlatformRole } from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { isStepUpFresh } from '../domain/step-up';
import { holdsEffectiveRole, holdsInertRole } from '../domain/subject';
import { ROLES_KEY, STEP_UP_KEY } from './decorators';
import { subjectFrom } from './subject-request';

/**
 * Rejects early when a route names roles the caller does not hold in this
 * session. A cheap first line, so a caller without the role never reaches
 * code that loads the resource. The use-case decides for real.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles || roles.length === 0) {
      return true;
    }

    const subject = subjectFrom(context.switchToHttp().getRequest<object>());
    if (subject.kind !== 'user') {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    if (holdsEffectiveRole(subject, roles)) {
      return true;
    }
    // Holding the role without a multi-factor session is a different answer
    // from not holding it: the person can fix it by enrolling. ACC-025.
    if (holdsInertRole(subject, roles)) {
      throw new AppError(ErrorCode.MFA_ENROLMENT_REQUIRED);
    }
    throw new AppError(ErrorCode.FORBIDDEN);
  }
}

/** Rejects early when a step-up route is called without a fresh re-authentication. */
@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<boolean | undefined>(STEP_UP_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) {
      return true;
    }

    const subject = subjectFrom(context.switchToHttp().getRequest<object>());
    if (subject.kind !== 'user') {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    if (!isStepUpFresh(subject, this.clock.now())) {
      throw new AppError(ErrorCode.STEP_UP_REQUIRED);
    }
    return true;
  }
}
