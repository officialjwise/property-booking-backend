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

  OrganizationCreate: 'organization.create',
  OrganizationRead: 'organization.read',
  OrganizationNoticesRead: 'organization.notices.read',
  OrganizationSuspend: 'organization.suspend',
  OrganizationReinstate: 'organization.reinstate',
  OrganizationClose: 'organization.close',
  MembershipList: 'membership.list',
  MembershipChangeRole: 'membership.change_role',
  MembershipRemove: 'membership.remove',
  InvitationCreate: 'invitation.create',
  InvitationRevoke: 'invitation.revoke',
  InvitationListOwn: 'invitation.list_own',
  InvitationAccept: 'invitation.accept',
  AgentProfileWrite: 'agent_profile.write',
  BranchCreate: 'branch.create',
  BranchList: 'branch.list',

  VerificationCaseOpen: 'verification_case.open',
  VerificationCaseRead: 'verification_case.read',
  VerificationCaseSubmit: 'verification_case.submit',
  VerificationEvidenceUpload: 'verification_evidence.upload',
  VerificationEvidenceList: 'verification_evidence.list',
  VerificationQueueRead: 'verification_queue.read',
  VerificationCaseClaim: 'verification_case.claim',
  VerificationCaseDecide: 'verification_case.decide',
  VerificationEvidenceAccess: 'verification_evidence.access',

  MandateGrant: 'mandate.grant',
  MandateRead: 'mandate.read',
  MandateAccept: 'mandate.accept',
  MandateRevise: 'mandate.revise',
  MandateRevoke: 'mandate.revoke',
  CommercialTermsRead: 'commercial_terms.read',
  CommercialTermsSet: 'commercial_terms.set',
  AuthorityRead: 'authority.read',

  ContentReport: 'content.report',
  ModerationQueueRead: 'moderation_queue.read',
  ModerationFlagRead: 'moderation_flag.read',
  ModerationFlagClaim: 'moderation_flag.claim',
  ModerationFlagDecide: 'moderation_flag.decide',
  ModerationDecisionList: 'moderation_decision.list',
  ModerationAppealCreate: 'moderation_appeal.create',
  ModerationAppealDecide: 'moderation_appeal.decide',

  PropertyCreate: 'property.create',
  PropertyList: 'property.list',
  PropertyRead: 'property.read',
  PropertyUpdate: 'property.update',
  PropertyArchive: 'property.archive',
  UnitCreate: 'unit.create',
  UnitList: 'unit.list',
  UnitRead: 'unit.read',
  UnitUpdate: 'unit.update',
  UnitArchive: 'unit.archive',
} as const;
export type Action = (typeof Action)[keyof typeof Action];

export const ALL_ACTIONS: readonly Action[] = Object.values(Action);
