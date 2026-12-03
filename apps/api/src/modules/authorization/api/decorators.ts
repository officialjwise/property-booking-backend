import {
  SetMetadata,
  createParamDecorator,
  type CustomDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { ErrorCode, type PlatformRole } from '@officialjwise/property-booking-contracts';
import { AppError } from '@/common/errors/app-error';
import type { Subject, UserSubject } from '../domain/subject';
import { subjectFrom } from './subject-request';

export const IS_PUBLIC_KEY = 'pmtp:public';
export const ROLES_KEY = 'pmtp:roles';
export const STEP_UP_KEY = 'pmtp:step-up';
export const OPTIONAL_SESSION_KEY = 'pmtp:optional-session';

/**
 * Opt a route out of authentication. Every other route requires a valid
 * access token: the default is closed, and opening one is a visible decision.
 */
export const Public = (): CustomDecorator => SetMetadata(IS_PUBLIC_KEY, true);

/**
 * With `@Public()`: anyone may call, and a caller who sends an access token is
 * recognised by it, so what they are shown may depend on who they are (a
 * member sees what the public may not). A token that is sent but not valid is
 * refused with `401`, never quietly treated as anonymous, so a client knows
 * to refresh it. Public routes without this ignore any token.
 */
export const OptionalSession = (): CustomDecorator => SetMetadata(OPTIONAL_SESSION_KEY, true);

/**
 * Early rejection for callers holding none of the roles. Never the only
 * check: the use-case still authorizes the specific action and resource.
 */
export const Roles = (...roles: PlatformRole[]): CustomDecorator => SetMetadata(ROLES_KEY, roles);

/**
 * Early rejection when the session has not re-authenticated recently. ACC-029.
 * The use-case's policy applies the same rule to the same action.
 */
export const RequireStepUp = (): CustomDecorator => SetMetadata(STEP_UP_KEY, true);

/** The authenticated subject of the request, of whatever kind. */
export const CurrentSubject = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Subject =>
    subjectFrom(context.switchToHttp().getRequest<object>()),
);

/** The authenticated user. Refuses anything else, so a handler never sees a partner by mistake. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): UserSubject => {
    const subject = subjectFrom(context.switchToHttp().getRequest<object>());
    if (subject.kind !== 'user') {
      throw new AppError(ErrorCode.UNAUTHENTICATED);
    }
    return subject;
  },
);
