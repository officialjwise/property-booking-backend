import {
  Body,
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthTokensResponse, LoginResponse } from '@officialjwise/property-booking-contracts';
import type { Request, Response } from 'express';
import { ApiErrors } from '@/common/http/openapi';
import { SensitiveRateLimit } from '@/common/throttling/sensitive-rate-limit';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Public } from '@/modules/authorization/public';
import { ConfirmPasswordResetUseCase } from '../application/credentials/confirm-password-reset.use-case';
import { RequestPasswordResetUseCase } from '../application/credentials/request-password-reset.use-case';
import { RegisterAccountUseCase } from '../application/registration/register-account.use-case';
import { VerifyEmailUseCase } from '../application/registration/verify-email.use-case';
import { CompleteMfaSignInUseCase } from '../application/sessions/complete-mfa-sign-in.use-case';
import { RefreshSessionUseCase } from '../application/sessions/refresh-session.use-case';
import { SignInUseCase } from '../application/sessions/sign-in.use-case';
import type { RequestOrigin } from '../application/shared/request-origin';
import {
  AcceptedResponseDto,
  AuthTokensResponseDto,
  EmailVerificationRequestDto,
  LoginRequestDto,
  MfaChallengeResponseDto,
  MfaVerificationRequestDto,
  PasswordResetConfirmationRequestDto,
  PasswordResetRequestDto,
  RegistrationRequestDto,
} from './dto/auth.dto';
import { Origin } from './origin.decorator';
import {
  REFRESH_COOKIE,
  presentedRefreshToken,
  refreshCookiePath,
  sendTokens,
} from './refresh-cookie';
import { RefuseCrossSiteGuard } from './cross-site.guard';

/** How the token responses document the cookie they set. */
const SETS_REFRESH_COOKIE = {
  'Set-Cookie': {
    description:
      `\`${REFRESH_COOKIE}\`: the single-use refresh token, HttpOnly, Secure, SameSite=Strict, for the ` +
      'authentication routes only, expiring with the session. The browser keeps it and sends it to ' +
      'POST /auth/tokens; no script can read it. Make these requests with `credentials: "include"`.',
    schema: { type: 'string' },
  },
};

@ApiTags('Authentication')
@Public()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly registerAccount: RegisterAccountUseCase,
    private readonly verifyEmail: VerifyEmailUseCase,
    private readonly signIn: SignInUseCase,
    private readonly completeMfaSignIn: CompleteMfaSignInUseCase,
    private readonly refreshSession: RefreshSessionUseCase,
    private readonly requestPasswordReset: RequestPasswordResetUseCase,
    private readonly confirmPasswordReset: ConfirmPasswordResetUseCase,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.cookiePath = refreshCookiePath(config.http.globalPrefix);
  }

  private readonly cookiePath: string;

  @Post('registrations')
  @HttpCode(HttpStatus.ACCEPTED)
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Start a registration',
    description:
      'Emails a link to the address. Answers 202 whether the address is new, pending or already registered, so it ' +
      'cannot be used to find out who has an account. Takes no password: the password, profile and consents are set ' +
      'when the link is completed at POST /auth/email-verifications, by whoever controls the inbox. At most one link ' +
      'a minute is sent to an address.',
  })
  @ApiAcceptedResponse({ type: AcceptedResponseDto })
  @ApiErrors([422, 'Malformed address, locale or time zone'], [429, 'Too many requests'])
  async register(
    @Body() body: RegistrationRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<AcceptedResponseDto> {
    return this.registerAccount.execute({ ...body, origin });
  }

  @Post('email-verifications')
  @HttpCode(HttpStatus.NO_CONTENT)
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Complete registration from the emailed link',
    description:
      'Verifies the address and activates the account with the password, display name and consents given here. ' +
      'The link works once, for 15 minutes. Notice versions must equal those from GET /legal-notices. ' +
      'Sign in afterwards with POST /auth/sessions.',
  })
  @ApiNoContentResponse({ description: 'The account is active.' })
  @ApiErrors(
    [
      422,
      'VALIDATION_FAILED for the password policy or a stale notice version; VERIFICATION_TOKEN_INVALID for a link that is unknown, used, superseded or expired',
    ],
    [429, 'Too many requests'],
  )
  async completeRegistration(
    @Body() body: EmailVerificationRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<void> {
    await this.verifyEmail.execute({ ...body, origin });
  }

  @Post('sessions')
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Sign in with a password',
    description:
      'Creates a session and returns an access token (201), with the single-use refresh token in an HttpOnly ' +
      'cookie, never in the body. When the account has ' +
      'two-step verification on, a correct password creates no session: the answer is 202 with a challenge, ' +
      'completed at POST /auth/mfa-verifications within five minutes. Switch on `outcome`. An unknown address, a ' +
      'wrong password and an unverified account all answer the same 401 INVALID_CREDENTIALS, in the same time. ' +
      'Repeated failures slow the identifier and the address down (429 with Retry-After) and then lock the ' +
      'identifier (423).',
  })
  @ApiCreatedResponse({
    type: AuthTokensResponseDto,
    description: 'Signed in.',
    headers: SETS_REFRESH_COOKIE,
  })
  @ApiAcceptedResponse({
    type: MfaChallengeResponseDto,
    description: 'Password accepted; the second factor is needed.',
  })
  @ApiErrors(
    [401, 'INVALID_CREDENTIALS'],
    [
      403,
      'ACCOUNT_SUSPENDED, only after a correct password; CROSS_SITE_REQUEST_REFUSED from a page on a site the API does not trust (ACC-024)',
    ],
    [422, 'Malformed request'],
    [423, 'ACCOUNT_LOCKED after repeated failures; retryAfterSeconds says when'],
    [429, 'RATE_LIMITED; Retry-After says when'],
  )
  @UseGuards(RefuseCrossSiteGuard)
  async createSession(
    @Body() body: LoginRequestDto,
    @Origin() origin: RequestOrigin,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponse> {
    const outcome = await this.signIn.execute({ ...body, origin });
    if (outcome.outcome === 'mfa_required') {
      response.status(HttpStatus.ACCEPTED);
      return outcome;
    }
    return sendTokens(response, outcome, this.cookiePath);
  }

  @Post('mfa-verifications')
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Finish signing in with the second factor',
    description:
      'Answers the challenge from POST /auth/sessions with exactly one of `code`, the six digits from the ' +
      'authenticator app, or `recoveryCode`. Creates a multi-factor (aal2) session. A code works once, and only ' +
      'within thirty seconds either side of now; a recovery code works once, ever. Wrong answers count towards the ' +
      'same lock as wrong passwords, and the fifth on one challenge ends it.',
  })
  @ApiCreatedResponse({ type: AuthTokensResponseDto, headers: SETS_REFRESH_COOKIE })
  @ApiErrors(
    [
      401,
      'MFA_INVALID for a wrong code; UNAUTHENTICATED when the challenge is unknown, used, expired or worn out: sign in again',
    ],
    [
      403,
      'ACCOUNT_SUSPENDED; CROSS_SITE_REQUEST_REFUSED from a page on a site the API does not trust (ACC-024)',
    ],
    [422, 'Malformed request, or not exactly one of code and recoveryCode'],
    [423, 'ACCOUNT_LOCKED after repeated failures'],
    [429, 'RATE_LIMITED; Retry-After says when'],
  )
  @UseGuards(RefuseCrossSiteGuard)
  async verifySecondFactor(
    @Body() body: MfaVerificationRequestDto,
    @Origin() origin: RequestOrigin,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthTokensResponse> {
    const tokens = await this.completeMfaSignIn.execute({ ...body, origin });
    return sendTokens(response, tokens, this.cookiePath);
  }

  @Post('tokens')
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Rotate the refresh token',
    description:
      `Exchanges the refresh token in the \`${REFRESH_COOKIE}\` cookie for a new access token, and sets the cookie ` +
      'to a new refresh token. Takes no body; send it with `credentials: "include"`. Each refresh token works once. ' +
      'Presenting one that was already used revokes the whole session, signing out everyone holding it, and answers ' +
      '401 TOKEN_REUSE_DETECTED. Never send two refreshes concurrently. A session ends 30 days after sign-in, or ' +
      'after 14 days without a refresh, whichever comes first. A browser request from a page on a site the API ' +
      'does not trust is refused before the cookie is read.',
  })
  @ApiCookieAuth('refreshCookie')
  @ApiCreatedResponse({ type: AuthTokensResponseDto, headers: SETS_REFRESH_COOKIE })
  @ApiErrors(
    [
      401,
      'REFRESH_COOKIE_MISSING without the cookie; UNAUTHENTICATED for an unknown, expired, idle or revoked session; TOKEN_REUSE_DETECTED for a used token',
    ],
    [
      403,
      'CROSS_SITE_REQUEST_REFUSED from a page on a site the API does not trust (ACC-024). The cookie is not read, and the session is unchanged',
    ],
  )
  @UseGuards(RefuseCrossSiteGuard)
  async rotateTokens(
    @Req() request: Request,
    @Origin() origin: RequestOrigin,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthTokensResponse> {
    const refreshToken = presentedRefreshToken(request);
    const tokens = await this.refreshSession.execute({ refreshToken, origin });
    return sendTokens(response, tokens, this.cookiePath);
  }

  @Post('password-resets')
  @HttpCode(HttpStatus.ACCEPTED)
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Request a password reset',
    description:
      'Emails a reset link if the address belongs to an active account. Answers 202 for every address, so it cannot ' +
      'be used to find out who has an account. At most one link a minute is sent to an address.',
  })
  @ApiAcceptedResponse({ type: AcceptedResponseDto })
  @ApiErrors([422, 'Malformed request'], [429, 'Too many requests'])
  async startPasswordReset(
    @Body() body: PasswordResetRequestDto,
    @Origin() origin: RequestOrigin,
  ): Promise<AcceptedResponseDto> {
    return this.requestPasswordReset.execute({ ...body, origin });
  }

  @Post('password-resets/confirmations')
  @HttpCode(HttpStatus.NO_CONTENT)
  @SensitiveRateLimit()
  @ApiOperation({
    summary: 'Set a new password from the emailed link',
    description:
      'The link works once, for 15 minutes. Every session on the account is ended, and the person is told by email. ' +
      'It does not lift a sign-in lock: a lock runs its course.',
  })
  @ApiNoContentResponse({ description: 'The password is changed; sign in with it.' })
  @ApiErrors(
    [
      422,
      'VALIDATION_FAILED for the password policy; VERIFICATION_TOKEN_INVALID for a link that is unknown, used, superseded or expired',
    ],
    [429, 'Too many requests'],
  )
  async finishPasswordReset(@Body() body: PasswordResetConfirmationRequestDto): Promise<void> {
    await this.confirmPasswordReset.execute(body);
  }
}
