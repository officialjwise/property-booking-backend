import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { CursorPage, MyWarningView } from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { ListMyWarningsUseCase } from '../application/administration/warnings';
import { MyWarningPageDto } from './dto/administration.dto';
import { presentMyWarning } from './presenters';

/** The warnings given to the signed-in person (ADM-022). */
@ApiTags('Account')
@ApiSession()
@Controller('me/warnings')
export class MeWarningsController {
  constructor(private readonly listMyWarnings: ListMyWarningsUseCase) {}

  @Get()
  @ApiOperation({
    summary: 'My warnings',
    description:
      'Newest first, withdrawn ones included and marked. No member of staff is named. To appeal one, open a ' +
      'support case at `POST /support-cases` with `category: appeal` and `subject: { type: warning, id }`.',
  })
  @ApiOkResponse({ type: MyWarningPageDto })
  @ApiErrors([422, 'A bad cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<MyWarningView>> {
    const page = await this.listMyWarnings.execute(subject, query);
    return { items: page.items.map(presentMyWarning), pageInfo: { ...page.pageInfo } };
  }
}
