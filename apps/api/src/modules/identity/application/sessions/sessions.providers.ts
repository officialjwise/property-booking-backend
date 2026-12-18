import type { Provider } from '@nestjs/common';
import { AccessTokenService } from './access-token.service';
import { AuthenticateAccessTokenUseCase } from './authenticate-access-token.use-case';
import { CompleteMfaSignInUseCase } from './complete-mfa-sign-in.use-case';
import { ImpersonationGrounds } from './impersonation-grounds';
import { ImpersonationTokens } from './impersonation-tokens';
import { ListSessionsUseCase } from './list-sessions.use-case';
import { LiveSessions } from './live-sessions';
import { RefreshSessionUseCase } from './refresh-session.use-case';
import { RevokeSessionUseCase } from './revoke-session.use-case';
import { SessionIssuer } from './session-issuer';
import { SessionRevoker } from './session-revoker';
import { SignInUseCase } from './sign-in.use-case';
import { SignOutUseCase } from './sign-out.use-case';
import { StepUpUseCase } from './step-up.use-case';

/** Signing in, with a second factor when there is one, signing out, rotating tokens, stepping up, and authenticating each request. */
export const SESSION_PROVIDERS: Provider[] = [
  AccessTokenService,
  SessionIssuer,
  SessionRevoker,
  AuthenticateAccessTokenUseCase,
  ImpersonationGrounds,
  ImpersonationTokens,
  LiveSessions,
  ListSessionsUseCase,
  RefreshSessionUseCase,
  RevokeSessionUseCase,
  SignInUseCase,
  CompleteMfaSignInUseCase,
  SignOutUseCase,
  StepUpUseCase,
];
