import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import {
  ErrorCode,
  EvidenceKind,
  PlatformRole,
  asIsoDateTime,
  type CursorPage,
  type EvidenceAccessGrantView,
  type EvidenceView,
  type VerificationCaseView,
} from '@officialjwise/property-booking-contracts';
import { AppError } from '@/common/errors/app-error';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Public, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  GetVerificationCaseUseCase,
  ListVerificationCasesUseCase,
  OpenVerificationCaseUseCase,
  SubmitVerificationCaseUseCase,
} from '../application/case.use-cases';
import {
  IssueEvidenceAccessUseCase,
  ListEvidenceUseCase,
  ReadEvidenceContentUseCase,
  UploadEvidenceUseCase,
} from '../application/evidence.use-cases';
import {
  ClaimVerificationCaseUseCase,
  DecideVerificationCaseUseCase,
  ReleaseVerificationClaimUseCase,
  VerificationQueueUseCase,
} from '../application/review.use-cases';
import { MAX_EVIDENCE_BYTES } from '../domain/evidence-content';
import { presentCase, presentEvidence } from './presenters';
import {
  EvidenceAccessGrantViewDto,
  EvidenceContentQueryDto,
  EvidenceViewDto,
  ListVerificationCasesQueryDto,
  OpenVerificationCaseRequestDto,
  UploadEvidenceRequestDto,
  VerificationCasePageDto,
  VerificationCaseViewDto,
  VerificationDecisionRequestDto,
} from './verification.dto';

/** What multer hands over for one file, without its type package. */
interface ReceivedFile {
  readonly buffer: Buffer;
  readonly size: number;
}

const CONCEALED = [404, 'No such case, or it belongs to an organization you are not in'] as const;
const OFFICERS_ONLY = [
  403,
  'FORBIDDEN unless a verification officer; MFA_ENROLMENT_REQUIRED when the role is held in a password-only session',
] as const;

/** Verification cases, from the applicant's side and the officer's. TRU-001 to TRU-008. */
@ApiTags('Verification')
@ApiSession()
@Controller('verification-cases')
export class VerificationCasesController {
  constructor(
    private readonly openCase: OpenVerificationCaseUseCase,
    private readonly getCase: GetVerificationCaseUseCase,
    private readonly listCases: ListVerificationCasesUseCase,
    private readonly submitCase: SubmitVerificationCaseUseCase,
    private readonly uploadEvidence: UploadEvidenceUseCase,
    private readonly listEvidence: ListEvidenceUseCase,
    private readonly claimCase: ClaimVerificationCaseUseCase,
    private readonly releaseClaim: ReleaseVerificationClaimUseCase,
    private readonly decideCase: DecideVerificationCaseUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Open a verification case',
    description:
      'Administrators of the organization only, for something it answers for: itself, an agent’s licence, a ' +
      'member’s identity, a property it owns. One open case per kind per subject (VERIFICATION_CASE_OPEN). ' +
      'Add evidence, then submit it for an officer.',
  })
  @ApiCreatedResponse({ type: VerificationCaseViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: a member, but not an administrator'],
    [404, 'No such organization or subject, or not one you belong to'],
    [409, 'VERIFICATION_CASE_OPEN'],
    [422, 'VALIDATION_FAILED, including a subject type that cannot be verified yet'],
  )
  async open(
    @CurrentUser() subject: UserSubject,
    @Body() body: OpenVerificationCaseRequestDto,
  ): Promise<VerificationCaseView> {
    return presentCase(await this.openCase.execute(subject, body));
  }

  @Get()
  @ApiOperation({
    summary: 'An organization’s verification cases',
    description: 'Its members, and verification officers. Newest first, cursor paginated.',
  })
  @ApiOkResponse({ type: VerificationCasePageDto })
  @ApiErrors(CONCEALED, [
    422,
    'organizationId missing or not a UUID, or an invalid cursor or limit',
  ])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: ListVerificationCasesQueryDto,
  ): Promise<CursorPage<VerificationCaseView>> {
    const { organizationId, ...page } = query;
    const result = await this.listCases.execute(subject, organizationId, page);
    return { items: result.items.map(presentCase), pageInfo: { ...result.pageInfo } };
  }

  @Get(':caseId')
  @ApiOperation({
    summary: 'A verification case',
    description:
      'Status, validity and the reason for the latest decision. Officers also see who holds it and the ' +
      'advisory pre-checks.',
  })
  @ApiOkResponse({ type: VerificationCaseViewDto })
  @ApiErrors(CONCEALED, [422, 'caseId is not a UUID'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<VerificationCaseView> {
    return presentCase(await this.getCase.execute(subject, caseId));
  }

  @Post(':caseId/evidence')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_EVIDENCE_BYTES, files: 1, fields: 4 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['kind', 'file'],
      properties: {
        kind: { type: 'string', enum: Object.values(EvidenceKind) },
        file: {
          type: 'string',
          format: 'binary',
          description: 'PDF, JPEG or PNG, at most 10 MiB.',
        },
      },
    },
  })
  @ApiOperation({
    summary: 'Add evidence to a case',
    description:
      'Administrators, while the case is a draft or more information was asked for. Accepted by its content, ' +
      'not its name: PDF, JPEG or PNG, at most 10 MiB. Location and device metadata are removed from images ' +
      'before it is stored. It is quarantined until the virus scan passes, and nobody can open it until then. ' +
      'It can never be downloaded by the organization again.',
  })
  @ApiCreatedResponse({ type: EvidenceViewDto })
  @ApiErrors(
    CONCEALED,
    [403, 'FORBIDDEN: a member, but not an administrator'],
    [409, 'VERIFICATION_STATE_INVALID: the case no longer takes evidence, or holds twenty files'],
    [413, 'PAYLOAD_TOO_LARGE: over 10 MiB'],
    [
      422,
      'EVIDENCE_REJECTED: not a PDF, JPEG or PNG by content, empty or malformed; or VALIDATION_FAILED',
    ],
  )
  async addEvidence(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
    @Body() body: UploadEvidenceRequestDto,
    @UploadedFile() file: ReceivedFile | undefined,
  ): Promise<EvidenceView> {
    if (!file) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
        details: [{ field: 'file', rule: 'required', message: 'file is required' }],
      });
    }
    return presentEvidence(
      await this.uploadEvidence.execute(subject, caseId, { content: file.buffer, kind: body.kind }),
    );
  }

  @Get(':caseId/evidence')
  @ApiOperation({
    summary: 'The evidence on a case',
    description:
      'What was uploaded and how its scan went. Never its content: officers open that by a logged link.',
  })
  @ApiOkResponse({ type: [EvidenceViewDto] })
  @ApiErrors(CONCEALED, [422, 'caseId is not a UUID'])
  async evidence(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<EvidenceView[]> {
    return (await this.listEvidence.execute(subject, caseId)).map(presentEvidence);
  }

  @Post(':caseId/submissions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Submit a case for review',
    description: 'Administrators, once it has evidence. It joins the verification officers’ queue.',
  })
  @ApiCreatedResponse({ type: VerificationCaseViewDto })
  @ApiErrors(
    CONCEALED,
    [403, 'FORBIDDEN: a member, but not an administrator'],
    [409, 'VERIFICATION_STATE_INVALID: no evidence, or not a draft or awaiting information'],
    [422, 'caseId is not a UUID'],
  )
  async submit(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<VerificationCaseView> {
    return presentCase(await this.submitCase.execute(subject, caseId));
  }

  @Post(':caseId/claims')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.VerificationOfficer)
  @ApiOperation({
    summary: 'Claim a case to work it',
    description:
      'Verification officers. Exclusive for thirty minutes or until decided or released; of two officers ' +
      'claiming at once, one gets it. Claiming a submitted case takes it into review.',
  })
  @ApiCreatedResponse({ type: VerificationCaseViewDto })
  @ApiErrors(
    OFFICERS_ONLY,
    [404, 'No such case'],
    [409, 'QUEUE_ITEM_CLAIMED; VERIFICATION_STATE_INVALID when it is not waiting for review'],
    [422, 'caseId is not a UUID'],
  )
  async claim(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<VerificationCaseView> {
    return presentCase(await this.claimCase.execute(subject, caseId));
  }

  @Delete(':caseId/claims/current')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(PlatformRole.VerificationOfficer)
  @ApiOperation({ summary: 'Release your claim', description: 'The case returns to the queue.' })
  @ApiNoContentResponse()
  @ApiErrors(
    OFFICERS_ONLY,
    [404, 'No such case'],
    [409, 'QUEUE_ITEM_CLAIMED: you do not hold it'],
    [422, 'caseId is not a UUID'],
  )
  async release(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<void> {
    await this.releaseClaim.execute(subject, caseId);
  }

  @Post(':caseId/decisions')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.VerificationOfficer)
  @ApiOperation({
    summary: 'Decide a case',
    description:
      'The officer holding it only: approve with a level and an end of validity, reject, or ask for more ' +
      'information, always with a reason the applicant sees. An approval lapses on its own at validUntil, ' +
      'which for a licence cannot be later than the licence itself.',
  })
  @ApiCreatedResponse({ type: VerificationCaseViewDto })
  @ApiErrors(
    OFFICERS_ONLY,
    [404, 'No such case'],
    [409, 'QUEUE_ITEM_CLAIMED; VERIFICATION_STATE_INVALID when you do not hold it in review'],
    [
      422,
      'VALIDATION_FAILED, including an approval without level or validUntil, or past what it approves',
    ],
  )
  async decide(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
    @Body() body: VerificationDecisionRequestDto,
  ): Promise<VerificationCaseView> {
    return presentCase(
      await this.decideCase.execute(subject, caseId, {
        outcome: body.outcome,
        reason: body.reason,
        ...(body.level ? { level: body.level } : {}),
        ...(body.validUntil ? { validUntil: new Date(body.validUntil) } : {}),
      }),
    );
  }
}

/** The officers' queue. ADM-006. */
@ApiTags('Verification')
@ApiSession()
@Controller('verification-queue')
export class VerificationQueueController {
  constructor(private readonly queue: VerificationQueueUseCase) {}

  @Get()
  @Roles(PlatformRole.VerificationOfficer)
  @ApiOperation({
    summary: 'Cases waiting for an officer',
    description: 'Oldest submission first, without those another officer holds. Cursor paginated.',
  })
  @ApiOkResponse({ type: VerificationCasePageDto })
  @ApiErrors(OFFICERS_ONLY, [422, 'Invalid cursor or limit'])
  async waiting(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<VerificationCaseView>> {
    const page = await this.queue.execute(subject, query);
    return { items: page.items.map(presentCase), pageInfo: { ...page.pageInfo } };
  }
}

/** Evidence content, for the officer holding the case. TRU-010. */
@ApiTags('Verification')
@Controller('verification-evidence')
export class VerificationEvidenceController {
  constructor(
    private readonly issueAccess: IssueEvidenceAccessUseCase,
    private readonly readContent: ReadEvidenceContentUseCase,
  ) {}

  @Post(':evidenceId/access-grants')
  @HttpCode(HttpStatus.CREATED)
  @ApiSession()
  @Roles(PlatformRole.VerificationOfficer)
  @ApiOperation({
    summary: 'Get a link to open evidence',
    description:
      'The officer holding the case only, for evidence the scan cleared. The link works for two minutes and ' +
      'its issuance is logged with officer, case, file and time.',
  })
  @ApiCreatedResponse({ type: EvidenceAccessGrantViewDto })
  @ApiErrors(
    OFFICERS_ONLY,
    [404, 'No such evidence'],
    [
      409,
      'QUEUE_ITEM_CLAIMED; VERIFICATION_STATE_INVALID without the claim or before the scan clears it',
    ],
    [422, 'evidenceId is not a UUID'],
  )
  async grant(
    @CurrentUser() subject: UserSubject,
    @Param('evidenceId', uuidParam('evidenceId')) evidenceId: string,
  ): Promise<EvidenceAccessGrantView> {
    const { url, expiresAt } = await this.issueAccess.execute(subject, evidenceId);
    return { url, expiresAt: asIsoDateTime(expiresAt) };
  }

  @Get(':evidenceId/content')
  @Public()
  @ApiProduces('application/pdf', 'image/jpeg', 'image/png')
  @ApiOperation({
    summary: 'Open evidence by its signed link',
    description:
      'Only as issued by the access grant: the signature is the credential, as with an object store’s signed ' +
      'URL. Any link that is altered, expired, never issued, or for evidence no longer clean answers 404.',
  })
  @ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
  @ApiErrors(
    [404, 'NOT_FOUND for any link that is not a live, issued one'],
    [422, 'Malformed link'],
  )
  async content(
    @Param('evidenceId', uuidParam('evidenceId')) evidenceId: string,
    @Query() query: EvidenceContentQueryDto,
  ): Promise<StreamableFile> {
    const { content, contentType } = await this.readContent.execute({
      evidenceId,
      grantId: query.grant,
      expires: query.expires,
      signature: query.signature,
    });
    return new StreamableFile(content, {
      type: contentType,
      disposition: 'attachment; filename="evidence"',
      length: content.length,
    });
  }
}
