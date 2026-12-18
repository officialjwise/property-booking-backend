/**
 * The identity module's public surface. Other modules reach accounts through
 * the authorization subject, not through identity's tables, so very little is
 * exported here.
 */
export { IdentityModule } from './identity.module';
export { AccessTokenGuard } from './api/access-token.guard';
// The verified address and the display name of an account, for organizations.
export { AccountDirectory } from './application/account/account-directory';
export {
  AccountStatusHooks,
  type AccountStatusHook,
  type ChangedAccountStatus,
} from './application/administration/account-status-hooks';
// Whose a warning is, for an appeal; whether someone is staff, for an assignment.
export { AccountWarnings } from './application/administration/warnings';
export { StaffRoster } from './application/administration/staff-roster';
// How many accounts there are, for the staff overview.
export { PeopleDirectory } from './application/administration/people-directory';
// A connection that outlives a request asks again, each time, whether its session still stands.
export { LiveSessions, type LiveSession } from './application/sessions/live-sessions';
export { IdentityEvent } from './application/notifications/identity-events';
// Other modules contribute the reasons an account cannot be closed yet:
// an active booking, an open payment, an open dispute.
export {
  AccountClosureBlockerRegistry,
  type AccountClosureCheck,
} from './application/closure/closure-blockers';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata.
export { IDENTITY_ENTITIES } from './infrastructure/entities/identity-entities';
// The seed runner's accounts, with credentials it generates. It refuses production.
export {
  newSeedAuthenticatorSecret,
  seedAuthenticatorCode,
  seedAuthenticatorUri,
  seedIdentity,
  type SeedAccount,
  type SeedAuthenticator,
} from './identity.seed';
// Profile photos and organization logos share one image pipeline: content
// checked, metadata stripped, malware-scanned, stored privately.
export { ProfileImageFiles, type AcceptedImage } from './infrastructure/profile-image-files';
export {
  IMAGE_UPLOAD_BODY,
  IMAGE_UPLOAD_CEILING_BYTES,
  ProfileImageViewDto,
  requireFile,
  sendImage,
} from './api/profile-photo.controller';
