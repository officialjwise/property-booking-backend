/**
 * Everything a subject can be authorized to do.
 *
 * An action is checked against a specific resource inside the use-case, never
 * only on a route. Each action names exactly one resource type in
 * `ACTION_RESOURCE_TYPES`, and the compiler refuses an action without one.
 */
export const Action = {
  ProfileRead: 'profile.read',
  ProfileUpdate: 'profile.update',
  SessionList: 'session.list',
  SessionRevoke: 'session.revoke',
  SessionStepUp: 'session.step_up',
  CredentialChange: 'credential.change',
  PersonalDataExport: 'personal_data.export',
  MfaRead: 'mfa.read',
  MfaEnrol: 'mfa.enrol',
  MfaActivate: 'mfa.activate',
  MfaRemove: 'mfa.remove',
  MfaRecoveryCodesRegenerate: 'mfa.recovery_codes.regenerate',
  ConsentRead: 'consent.read',
  ConsentRecord: 'consent.record',
  AccountClose: 'account.close',
  UserSuspend: 'user.suspend',
  UserReinstate: 'user.reinstate',
  PlatformRoleGrant: 'platform_role.grant',
  PlatformRoleRevoke: 'platform_role.revoke',
} as const;
export type Action = (typeof Action)[keyof typeof Action];

export const ALL_ACTIONS: readonly Action[] = Object.values(Action);
