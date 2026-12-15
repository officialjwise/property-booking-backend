import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  type CursorPage,
  type CursorPageQuery,
  type OrganizationRole,
} from '@officialjwise/property-booking-contracts';
import { DataSource, MoreThan } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';
import { OutboxService } from '@/modules/outbox/public';
import { acceptsMembers } from '../../domain/organization-lifecycle';
import { INVITATION_LIFETIME_DAYS, normaliseEmail } from '../../domain/memberships';
import type {
  OrganizationEntity,
  OrganizationInvitationEntity,
} from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { MembershipDescriber, type MembershipRecord } from '../memberships/membership-describer';
import { ORGANIZATION_AGGREGATE, OrganizationEvent } from '../organization-events';
import { lockOrganization, withCurrentMemberships } from '../shared/organization-access';
import { StaffSeats, seatsTaken } from '../shared/staff-seats';

/** An invitation with the name of the organization that sent it. */
export interface InvitationRecord {
  readonly invitation: OrganizationInvitationEntity;
  readonly organizationDisplayName: string;
}

const DAY_MS = 86_400_000;

function membersNotAccepted(organization: OrganizationEntity): AppError {
  return new AppError(
    ErrorCode.ORGANIZATION_STATE_INVALID,
    `An organization that is ${organization.status.replace('_', ' ')} cannot take on members.`,
  );
}

/** `POST /organizations/{organizationId}/invitations`. ORG-009. Administrators only. */
@Injectable()
export class InviteMemberUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly seats: StaffSeats,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    input: { readonly email: string; readonly role: OrganizationRole },
  ): Promise<InvitationRecord> {
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    return this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.InvitationCreate, {
        type: 'organization',
        id: organizationId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      if (!acceptsMembers(organization.status)) {
        throw membersNotAccepted(organization);
      }
      const email = normaliseEmail(input.email);
      const now = this.clock.now();
      const pending = await OrganizationTables.invitations.count(manager, scope, {
        emailNormalized: email,
        status: 'pending',
        expiresAt: MoreThan(now),
      });
      if (pending > 0) {
        throw conflict('An invitation to that address is already open.');
      }
      // ADS-020, ADS-021: a seat is an active member or an open invitation,
      // counted under the organization's lock against the seats held now.
      const held = await this.seats.held(manager, organizationId, now);
      if (held !== null) {
        const inUse =
          (await OrganizationTables.memberships.count(manager, scope, { status: 'active' })) +
          (await OrganizationTables.invitations.count(manager, scope, {
            status: 'pending',
            expiresAt: MoreThan(now),
          }));
        if (inUse >= held) {
          throw seatsTaken(organizationId, held, inUse);
        }
      }
      // A lapsed invitation to the same address gives way to the new one.
      await OrganizationTables.invitations.update(
        manager,
        scope,
        { emailNormalized: email, status: 'pending' },
        { status: 'revoked', emailNormalized: null, respondedAt: now, respondedBy: actor.userId },
      );
      const invitation = await OrganizationTables.invitations.insert(manager, scope, {
        id: randomUUID(),
        organizationId,
        emailNormalized: email,
        role: input.role,
        status: 'pending',
        invitedBy: actor.userId,
        createdAt: now,
        expiresAt: new Date(now.getTime() + INVITATION_LIFETIME_DAYS * DAY_MS),
        respondedAt: null,
        respondedBy: null,
      });
      await this.audit.record(
        {
          action: AuditAction.OrganizationInvitationCreated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'organization_invitation',
          targetId: invitation.id,
          metadata: { role: input.role },
        },
        manager,
      );
      await this.outbox.publish(
        {
          aggregateType: ORGANIZATION_AGGREGATE,
          aggregateId: organizationId,
          eventType: OrganizationEvent.InvitationCreated,
          payload: { organizationId, invitationId: invitation.id },
        },
        manager,
      );
      return { invitation, organizationDisplayName: organization.displayName };
    });
  }
}

/** `DELETE /organizations/{organizationId}/invitations/{invitationId}`. ORG-010. */
@Injectable()
export class RevokeInvitationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, organizationId: string, invitationId: string): Promise<void> {
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    await this.dataSource.transaction(async (manager) => {
      await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      const invitation = await OrganizationTables.invitations.findOne(manager, scope, {
        id: invitationId,
        status: 'pending',
      });
      if (!invitation) {
        throw notFound('Invitation');
      }
      this.authorization.ensure(actor, Action.InvitationRevoke, {
        type: 'organization_invitation',
        organizationId,
        isAddressedToSubject: false,
      });
      const now = this.clock.now();
      await OrganizationTables.invitations.update(
        manager,
        scope,
        { id: invitationId, status: 'pending' },
        { status: 'revoked', emailNormalized: null, respondedAt: now, respondedBy: actor.userId },
      );
      await this.audit.record(
        {
          action: AuditAction.OrganizationInvitationRevoked,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'organization_invitation',
          targetId: invitationId,
        },
        manager,
      );
    });
  }
}

/** `GET /me/organization-invitations`. Open invitations to the caller's verified address. */
@Injectable()
export class ListMyInvitationsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly directory: AccountDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<InvitationRecord>> {
    this.authorization.ensure(subject, Action.InvitationListOwn, {
      type: 'user',
      id: subject.userId,
    });
    const manager = this.dataSource.manager;
    const email = await this.directory.verifiedEmailOf(manager, subject.userId);
    if (email === null) {
      return {
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: pageLimit(query) },
      };
    }
    // Across every organization that sent one: the address, not a
    // membership, is what connects them to the caller.
    const scope = OrganizationScope.forSystem('own-invitations');
    const rows = await keysetPage(
      OrganizationTables.invitations
        .createQueryBuilder(manager, scope, 'invitation')
        .andWhere('invitation.emailNormalized = :email', { email })
        .andWhere('invitation.status = :status', { status: 'pending' })
        .andWhere('invitation.expiresAt > :now', { now: this.clock.now() }),
      'invitation',
      'createdAt',
      query,
    ).getMany();
    const page = toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
    const organizations = await OrganizationTables.organizations.find(
      manager,
      scope.restrictTo(page.items.map((invitation) => invitation.organizationId)),
    );
    const names = new Map(
      organizations.map((organization) => [organization.id, organization.displayName]),
    );
    return {
      items: page.items.map((invitation) => ({
        invitation,
        organizationDisplayName: names.get(invitation.organizationId) ?? '',
      })),
      pageInfo: page.pageInfo,
    };
  }
}

/**
 * `POST /organization-invitations/{invitationId}/acceptances`. ORG-009. Only
 * the account verified at the invited address can accept; to anyone else the
 * invitation does not exist (`INVITATION_INVALID`, as for an unknown,
 * expired, revoked or used one).
 */
@Injectable()
export class AcceptInvitationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly directory: AccountDirectory,
    private readonly describer: MembershipDescriber,
    private readonly seats: StaffSeats,
  ) {}

  async execute(subject: UserSubject, invitationId: string): Promise<MembershipRecord> {
    return this.dataSource.transaction(async (manager) => {
      const email = await this.directory.verifiedEmailOf(manager, subject.userId);
      // The invitee is not a member yet, so no membership scope reaches the
      // invitation; this one reaches it and is refused unless it is theirs.
      const lookup = OrganizationScope.forSystem('invitation-acceptance');
      const found = await OrganizationTables.invitations.findOne(manager, lookup, {
        id: invitationId,
      });
      const now = this.clock.now();
      const isAddressedToSubject =
        found !== null &&
        email !== null &&
        found.status === 'pending' &&
        found.emailNormalized === email &&
        found.expiresAt.getTime() > now.getTime();
      if (
        !found ||
        !this.authorization.can(subject, Action.InvitationAccept, {
          type: 'organization_invitation',
          organizationId: found.organizationId,
          isAddressedToSubject,
        })
      ) {
        throw new AppError(ErrorCode.INVITATION_INVALID, 'That invitation is not open to you.');
      }

      const scope = OrganizationScope.forSystem('invitation-acceptance', [found.organizationId]);
      const organization = await lockOrganization(manager, scope, found.organizationId);
      if (!organization) {
        throw new AppError(ErrorCode.INVITATION_INVALID, 'That invitation is not open to you.');
      }
      if (!acceptsMembers(organization.status)) {
        throw membersNotAccepted(organization);
      }
      const already = await OrganizationTables.memberships.count(manager, scope, {
        userId: subject.userId,
        status: 'active',
      });
      if (already > 0) {
        throw conflict('You are already a member of that organization.');
      }
      // ADS-022: seats lowered since the invitation was sent stop the
      // acceptance, not the invitation: it stays open, to be accepted once a
      // seat is free again.
      const held = await this.seats.held(manager, found.organizationId, now);
      if (held !== null) {
        const members = await OrganizationTables.memberships.count(manager, scope, {
          status: 'active',
        });
        if (members >= held) {
          throw seatsTaken(found.organizationId, held, members);
        }
      }
      const changed = await OrganizationTables.invitations.update(
        manager,
        scope,
        { id: invitationId, status: 'pending' },
        {
          status: 'accepted',
          emailNormalized: null,
          respondedAt: now,
          respondedBy: subject.userId,
        },
      );
      if (changed === 0) {
        throw new AppError(ErrorCode.INVITATION_INVALID, 'That invitation is not open to you.');
      }
      const membership = await OrganizationTables.memberships.insert(manager, scope, {
        id: randomUUID(),
        organizationId: found.organizationId,
        userId: subject.userId,
        role: found.role,
        status: 'active',
        invitationId,
        joinedAt: now,
        updatedAt: now,
        removedAt: null,
        removedBy: null,
        removalReason: null,
      });
      await this.audit.record(
        {
          action: AuditAction.OrganizationMemberJoined,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: found.organizationId,
          targetType: 'organization_membership',
          targetId: membership.id,
          metadata: { invitationId, role: found.role },
        },
        manager,
      );
      const [record] = await this.describer.describe(manager, scope, [membership]);
      return record!;
    });
  }
}
