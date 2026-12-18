import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  AgentProfileView,
  BranchView,
  CursorPage,
  InvitationView,
  MembershipView,
} from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { CreateBranchUseCase, ListBranchesUseCase } from '../application/branches/branch.use-cases';
import {
  AcceptInvitationUseCase,
  InviteMemberUseCase,
  ListMyInvitationsUseCase,
  RevokeInvitationUseCase,
} from '../application/invitations/invitation.use-cases';
import {
  ChangeMembershipRoleUseCase,
  ListMembershipsUseCase,
  RemoveMembershipUseCase,
} from '../application/memberships/membership.use-cases';
import { PutAgentProfileUseCase } from '../application/profiles/put-agent-profile.use-case';
import {
  AgentProfileRequestDto,
  AgentProfileViewDto,
  BranchPageDto,
  BranchViewDto,
  ChangeMembershipRoleRequestDto,
  CreateBranchRequestDto,
  CreateInvitationRequestDto,
  InvitationPageDto,
  InvitationViewDto,
  MembershipPageDto,
  MembershipsQueryDto,
  MembershipViewDto,
} from './dto/organization.dto';
import {
  presentAgentProfile,
  presentBranch,
  presentInvitation,
  presentMembership,
} from './presenters';

const CONCEALED = [404, 'No such organization or member, or you are not a member of it'] as const;
const NOT_ADMINISTRATOR = [403, 'FORBIDDEN: a member, but not an administrator'] as const;
const STATE = [
  409,
  'ORGANIZATION_STATE_INVALID when the organization is suspended or closed',
] as const;

/** Who belongs to an organization, and in what role. ORG-009 to ORG-013. */
@ApiTags('Organization members')
@ApiSession()
@Controller('organizations/:organizationId')
export class OrganizationMembersController {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly listMemberships: ListMembershipsUseCase,
    private readonly changeRole: ChangeMembershipRoleUseCase,
    private readonly removeMembership: RemoveMembershipUseCase,
    private readonly inviteMember: InviteMemberUseCase,
    private readonly revokeInvitation: RevokeInvitationUseCase,
    private readonly putAgentProfile: PutAgentProfileUseCase,
    private readonly createBranch: CreateBranchUseCase,
    private readonly listBranches: ListBranchesUseCase,
  ) {}

  @Get('memberships')
  @ApiOperation({
    summary: 'The members',
    description:
      'Active members, newest first, with each agent’s licence and its status as of now. Cursor paginated. ' +
      'Filter by role, several at once.',
  })
  @ApiOkResponse({ type: MembershipPageDto })
  @ApiErrors(CONCEALED, [
    422,
    'organizationId is not a UUID, an unknown role, or an invalid cursor or limit',
  ])
  async members(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: MembershipsQueryDto,
  ): Promise<CursorPage<MembershipView>> {
    const page = await this.listMemberships.execute(subject, organizationId, query);
    return { items: page.items.map(presentMembership), pageInfo: { ...page.pageInfo } };
  }

  @Patch('memberships/:membershipId')
  @ApiOperation({
    summary: 'Change a member’s role',
    description:
      'Administrators only. The organization always keeps at least one administrator: demoting the last ' +
      'one is refused with LAST_ADMINISTRATOR. Takes effect on the member’s next request.',
  })
  @ApiOkResponse({ type: MembershipViewDto })
  @ApiErrors(
    CONCEALED,
    NOT_ADMINISTRATOR,
    [409, 'LAST_ADMINISTRATOR; ORGANIZATION_STATE_INVALID when the organization is closed'],
    [422, 'An identifier is not a UUID, or role is not an organization role'],
  )
  async changeMemberRole(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('membershipId', uuidParam('membershipId')) membershipId: string,
    @Body() body: ChangeMembershipRoleRequestDto,
  ): Promise<MembershipView> {
    return presentMembership(
      await this.changeRole.execute(subject, organizationId, membershipId, body.role),
    );
  }

  @Delete('memberships/:membershipId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a member, or leave',
    description:
      'Administrators remove others; anyone may remove themselves. Access ends on the member’s next request. ' +
      'The membership is kept as history, so what they did stays attributable. The last administrator ' +
      'cannot be removed or leave: LAST_ADMINISTRATOR.',
  })
  @ApiNoContentResponse()
  @ApiErrors(
    CONCEALED,
    NOT_ADMINISTRATOR,
    [409, 'LAST_ADMINISTRATOR; ORGANIZATION_STATE_INVALID when the organization is closed'],
    [422, 'An identifier is not a UUID'],
  )
  async removeMember(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('membershipId', uuidParam('membershipId')) membershipId: string,
  ): Promise<void> {
    await this.removeMembership.execute(subject, organizationId, membershipId);
  }

  @Post('invitations')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Invite someone to join',
    description:
      'Administrators only. The person sees it at GET /me/organization-invitations once signed in with that ' +
      'address, and it lapses after fourteen days. No email is sent yet: delivery arrives with notifications.',
  })
  @ApiCreatedResponse({ type: InvitationViewDto })
  @ApiErrors(
    CONCEALED,
    NOT_ADMINISTRATOR,
    [409, 'An invitation to that address is already open; ' + STATE[1]],
    [422, 'organizationId is not a UUID, an invalid address, or an unknown role'],
  )
  async invite(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: CreateInvitationRequestDto,
  ): Promise<InvitationView> {
    return presentInvitation(
      await this.inviteMember.execute(subject, organizationId, body),
      this.clock,
    );
  }

  @Delete('invitations/:invitationId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Withdraw an invitation',
    description: 'Administrators only, while it is still open.',
  })
  @ApiNoContentResponse()
  @ApiErrors(CONCEALED, NOT_ADMINISTRATOR, [422, 'An identifier is not a UUID'])
  async revoke(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('invitationId', uuidParam('invitationId')) invitationId: string,
  ): Promise<void> {
    await this.revokeInvitation.execute(subject, organizationId, invitationId);
  }

  @Put('agent-profiles/:userId')
  @ApiOperation({
    summary: 'Record a member’s practising licence',
    description:
      'The agent themselves or an administrator. Changing any detail ends the current licence verification: ' +
      'a changed licence counts only once verified again. Status is derived on every read.',
  })
  @ApiOkResponse({ type: AgentProfileViewDto })
  @ApiErrors(
    CONCEALED,
    NOT_ADMINISTRATOR,
    [409, 'ORGANIZATION_STATE_INVALID when the organization is closed'],
    [422, 'An identifier is not a UUID, or a licence field is missing or malformed'],
  )
  async putProfile(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Param('userId', uuidParam('userId')) userId: string,
    @Body() body: AgentProfileRequestDto,
  ): Promise<AgentProfileView> {
    return presentAgentProfile(
      await this.putAgentProfile.execute(subject, organizationId, userId, body),
    );
  }

  @Post('branches')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Open a branch',
    description: 'Administrators only. Names are unique within the organization, ignoring case.',
  })
  @ApiCreatedResponse({ type: BranchViewDto })
  @ApiErrors(
    CONCEALED,
    NOT_ADMINISTRATOR,
    [
      409,
      'A branch with that name exists; ORGANIZATION_STATE_INVALID when the organization is closed',
    ],
    [422, 'organizationId is not a UUID, or the name is missing'],
  )
  async openBranch(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: CreateBranchRequestDto,
  ): Promise<BranchView> {
    return presentBranch(await this.createBranch.execute(subject, organizationId, body.name));
  }

  @Get('branches')
  @ApiOperation({ summary: 'The branches', description: 'Newest first. Cursor paginated.' })
  @ApiOkResponse({ type: BranchPageDto })
  @ApiErrors(CONCEALED, [422, 'organizationId is not a UUID, or an invalid cursor or limit'])
  async branches(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<BranchView>> {
    const page = await this.listBranches.execute(subject, organizationId, query);
    return { items: page.items.map(presentBranch), pageInfo: { ...page.pageInfo } };
  }
}

/** Invitations from the invitee's side. */
@ApiTags('Organization members')
@ApiSession()
@Controller()
export class InvitationResponsesController {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly listMyInvitations: ListMyInvitationsUseCase,
    private readonly acceptInvitation: AcceptInvitationUseCase,
  ) {}

  @Get('me/organization-invitations')
  @ApiOperation({
    summary: 'Invitations to you',
    description:
      'Open invitations to your verified address, from any organization. Newest first, cursor paginated.',
  })
  @ApiOkResponse({ type: InvitationPageDto })
  @ApiErrors([422, 'Invalid cursor or limit'])
  async mine(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<InvitationView>> {
    const page = await this.listMyInvitations.execute(subject, query);
    return {
      items: page.items.map((record) => presentInvitation(record, this.clock)),
      pageInfo: { ...page.pageInfo },
    };
  }

  @Post('organization-invitations/:invitationId/acceptances')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Accept an invitation',
    description:
      'Only the account verified at the invited address can accept. To anyone else, and once it has lapsed, ' +
      'been withdrawn or been used, it answers INVITATION_INVALID.',
  })
  @ApiCreatedResponse({ type: MembershipViewDto })
  @ApiErrors(
    [404, 'INVITATION_INVALID'],
    [409, 'You are already a member; ' + STATE[1]],
    [422, 'invitationId is not a UUID'],
  )
  async accept(
    @CurrentUser() subject: UserSubject,
    @Param('invitationId', uuidParam('invitationId')) invitationId: string,
  ): Promise<MembershipView> {
    return presentMembership(await this.acceptInvitation.execute(subject, invitationId));
  }
}
