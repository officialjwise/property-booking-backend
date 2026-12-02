/** Why an action was refused. Logged, never shown to the caller verbatim. */
export const DenialReason = {
  Unauthenticated: 'unauthenticated',
  NotPermitted: 'not_permitted',
  StepUpRequired: 'step_up_required',
  MfaEnrolmentRequired: 'mfa_enrolment_required',
  /** A staff account's last second factor cannot be removed. ACC-025. */
  MfaMandatory: 'mfa_mandatory',
  ImpersonationForbidden: 'impersonation_forbidden',
  NoPolicy: 'no_policy',
  ResourceMismatch: 'resource_mismatch',
} as const;
export type DenialReason = (typeof DenialReason)[keyof typeof DenialReason];

export type Decision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: DenialReason;
      /**
       * True where the existence of the resource is itself privileged. The
       * caller then gets `404`, exactly as if the resource did not exist.
       */
      readonly concealExistence: boolean;
    };

export type Denial = Extract<Decision, { readonly allowed: false }>;

const ALLOWED: Decision = Object.freeze({ allowed: true as const });

export function allow(): Decision {
  return ALLOWED;
}

export function deny(reason: DenialReason, options: { conceal?: boolean } = {}): Decision {
  return Object.freeze({
    allowed: false as const,
    reason,
    concealExistence: options.conceal ?? false,
  });
}

/** The first refusal among several checks, evaluated lazily and in order. */
export function firstDenial(...checks: ReadonlyArray<() => Decision>): Decision {
  for (const check of checks) {
    const decision = check();
    if (!decision.allowed) {
      return decision;
    }
  }
  return ALLOWED;
}
