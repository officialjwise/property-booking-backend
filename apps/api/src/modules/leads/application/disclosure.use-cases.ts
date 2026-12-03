import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ContactDisclosurePoint,
  ErrorCode,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';
import { ListingDirectory } from '@/modules/listings/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import type { ContactDisclosureEntity } from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { publicListing } from './enquiry.use-cases';
import { ContactPolicies, participantScope } from './lead-support';

export interface ContactDisclosureRecord {
  readonly disclosure: ContactDisclosureEntity;
  readonly organizationName: string;
  readonly agentDisplayName: string | null;
  readonly email: string;
}

/**
 * `POST /contact-disclosures`. LEAD-023, LEAD-024.
 *
 * A listing's contact details are not in search results or on the listing
 * page. They are disclosed to a person only at the point the market allows:
 * never, after the person has enquired, or on request. The contact given is
 * the agent responsible: the lead's assignee if the person has a lead, or
 * the agent the publication relies on. Every disclosure is recorded with
 * who received whose details, for which listing, and when; that record is
 * never changed.
 */
@Injectable()
export class DiscloseContactUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly organizations: OrganizationQueries,
    private readonly accounts: AccountDirectory,
    private readonly policies: ContactPolicies,
  ) {}

  execute(subject: UserSubject, listingId: string): Promise<ContactDisclosureRecord> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await publicListing(manager, this.listings, listingId);
      this.authorization.ensure(subject, Action.ContactDisclosureCreate, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      if ((await this.accounts.verifiedEmailOf(manager, subject.userId)) === null) {
        throw new AppError(
          ErrorCode.ACCOUNT_NOT_VERIFIED,
          'Verify your email address before asking for contact details.',
        );
      }
      const standing = await this.organizations.standingOf(manager, listing.organizationId);
      const point = this.policies.disclosurePointFor(standing?.countryCode ?? null);
      if (point === ContactDisclosurePoint.Never) {
        throw new AppError(
          ErrorCode.CONTACT_DISCLOSURE_NOT_PERMITTED,
          'Contact details are not disclosed in this market. Use the conversation.',
        );
      }
      const [lead] = await LeadTables.leads.find(
        manager,
        participantScope(listing.organizationId),
        {
          where: { seekerUserId: subject.userId, listingId: listing.id },
          order: { lastEnquiredAt: 'DESC', id: 'DESC' },
          take: 1,
        },
      );
      if (point === ContactDisclosurePoint.AfterEnquiry && !lead) {
        throw new AppError(
          ErrorCode.ENQUIRY_REQUIRED,
          'Contact details are disclosed after an enquiry about the listing.',
        );
      }
      const agentUserId = lead?.assigneeUserId ?? listing.agentUserId;
      const email = agentUserId ? await this.accounts.verifiedEmailOf(manager, agentUserId) : null;
      if (!agentUserId || !email) {
        throw new AppError(
          ErrorCode.CONTACT_DISCLOSURE_NOT_PERMITTED,
          'No agent with confirmed contact details is responsible for this listing yet. Use the conversation.',
        );
      }
      const now = this.clock.now();
      const disclosure = await LeadTables.disclosures.insert(
        manager,
        OrganizationScope.forSystem('event-reaction', [listing.organizationId]),
        {
          id: randomUUID(),
          organizationId: listing.organizationId,
          listingId: listing.id,
          recipientUserId: subject.userId,
          disclosedUserId: agentUserId,
          disclosurePoint: point,
          disclosedAt: now,
        },
      );
      await this.audit.record(
        {
          action: AuditAction.ContactDisclosed,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
          metadata: { disclosedUserId: agentUserId, point },
        },
        manager,
      );
      const names = await this.accounts.displayNamesOf(manager, [agentUserId]);
      return {
        disclosure,
        organizationName: standing?.displayName ?? '',
        agentDisplayName: names.get(agentUserId) ?? null,
        email,
      };
    });
  }
}
