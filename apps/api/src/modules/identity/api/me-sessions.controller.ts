import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import type { CursorPage, SessionView } from '@officialjwise/property-booking-contracts';
import type { Response } from 'express';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { CurrentUser, RequireStepUp, type UserSubject } from '@/modules/authorization/public';
import { ListSessionsUseCase } from '../application/sessions/list-sessions.use-case';
import { RevokeSessionUseCase } from '../application/sessions/revoke-session.use-case';
import { SignOutUseCase } from '../application/sessions/sign-out.use-case';
import { SessionPageDto } from './dto/account.dto';
import { presentSession } from './presenters';
import { REFRESH_COOKIE, clearRefreshCookie, refreshCookiePath } from './refresh-cookie';

@ApiTags('Accounts')
@ApiSession()
@Controller('me/sessions')
export class MeSessionsController {
  constructor(
    private readonly listSessions: ListSessionsUseCase,
    private readonly signOut: SignOutUseCase,
    private readonly revokeSession: RevokeSessionUseCase,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.cookiePath = refreshCookiePath(config.http.globalPrefix);
  }

  private readonly cookiePath: string;

  @Get()
  @ApiOperation({
    summary: 'Live sessions',
    description:
      'Every unexpired, unrevoked session on the account, newest first. Cursor paginated.',
  })
  @ApiOkResponse({ type: SessionPageDto })
  @ApiErrors([422, 'Invalid cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<SessionView>> {
    const page = await this.listSessions.execute(subject, query);
    return {
      items: page.items.map((session) => presentSession(session, subject.sessionId)),
      pageInfo: { ...page.pageInfo },
    };
  }

  // Declared before `:sessionId` so the literal segment wins the match.
  @Delete('current')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Sign out',
    description:
      'Ends the session this request was made with. Its refresh token stops working at once, and the ' +
      `\`${REFRESH_COOKIE}\` cookie is cleared, for a request made with \`credentials: "include"\`.`,
  })
  @ApiNoContentResponse()
  async signOutCurrent(
    @CurrentUser() subject: UserSubject,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.signOut.execute(subject);
    clearRefreshCookie(response, this.cookiePath);
  }

  @Delete(':sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireStepUp()
  @ApiOperation({
    summary: 'End a session',
    description:
      'Ends one of your sessions, for example on a lost device. It stops working on its next request. ' +
      "Another person's session answers 404, exactly as one that does not exist. Needs a step-up within the last " +
      'five minutes (OWASP ASVS 3.3.4), so a stolen session cannot sign its owner out everywhere else.',
  })
  @ApiNoContentResponse()
  @ApiErrors(
    [403, 'STEP_UP_REQUIRED: confirm it is you at POST /me/step-ups first'],
    [404, 'No such session of yours'],
    [422, 'sessionId is not a UUID'],
  )
  async revoke(
    @CurrentUser() subject: UserSubject,
    @Param('sessionId', uuidParam('sessionId')) sessionId: string,
  ): Promise<void> {
    await this.revokeSession.execute(subject, sessionId);
  }
}
