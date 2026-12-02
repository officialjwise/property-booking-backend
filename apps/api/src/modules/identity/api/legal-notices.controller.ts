import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@/modules/authorization/public';
import { GetLegalNoticesUseCase } from '../application/account/get-legal-notices.use-case';
import { LegalNoticesResponseDto } from './dto/account.dto';

@ApiTags('Accounts')
@Public()
@Controller('legal-notices')
export class LegalNoticesController {
  constructor(private readonly getLegalNotices: GetLegalNoticesUseCase) {}

  @Get()
  @ApiOperation({
    summary: 'Notice versions in force',
    description:
      'The terms of service, privacy notice and marketing notice versions. Show the matching text, and send these ' +
      'exact strings back when the person accepts.',
  })
  @ApiOkResponse({ type: LegalNoticesResponseDto })
  notices(): LegalNoticesResponseDto {
    return this.getLegalNotices.execute();
  }
}
