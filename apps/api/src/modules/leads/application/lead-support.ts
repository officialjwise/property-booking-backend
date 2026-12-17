import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ContactDisclosurePoint,
  ContactTextPolicy,
  ErrorCode,
  LeadEventType,
  LicenceStatus,
  OrganizationRole,
  OrganizationStatus,
  type ContactTextCheck,
  type LeadLostReason,
  type LeadStatus,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AppError } from '@/common/errors/app-error';
import { OrganizationScope } from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';
import {
  AgentLicences,
  OrganizationQueries,
  activeMembersOf,
  requiresPractisingLicence,
} from '@/modules/organizations/public';
import { CONTACT_MASK, scanForContactDetails } from '../domain/contact-detection';
import type { LeadEntity } from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';

/** Roles that work leads and attend viewings (LEAD-010). */
export const LEAD_WORK_ROLES: readonly OrganizationRole[] = [
  OrganizationRole.Administrator,
  OrganizationRole.Agent,
];

/**
 * The scope a party who is not a member reaches an organization's row with:
 * the person who enquired, offered or is to view. The row is read by its id
 * and the policy then decides on the party named in it, never on membership.
 */
export function participantScope(organizationId?: string): OrganizationScope {
  return organizationId === undefined
    ? OrganizationScope.forSystem('participant-access')
    : OrganizationScope.forSystem('participant-access', [organizationId]);
}

export function leadResource(lead: Pick<LeadEntity, 'organizationId' | 'seekerUserId'>) {
  return {
    type: 'lead' as const,
    organizationId: lead.organizationId,
    seekerUserId: lead.seekerUserId,
  };
}

export async function recordLeadEvent(
  manager: EntityManager,
  lead: Pick<LeadEntity, 'id' | 'organizationId'>,
  event: {
    readonly type: LeadEventType;
    readonly fromStatus?: LeadStatus | null;
    readonly toStatus?: LeadStatus | null;
    readonly lostReason?: LeadLostReason | null;
    readonly assigneeUserId?: string | null;
    readonly actorUserId: string | null;
    readonly at: Date;
  },
): Promise<void> {
  await LeadTables.events.insert(
    manager,
    OrganizationScope.forSystem('event-reaction', [lead.organizationId]),
    {
      id: randomUUID(),
      organizationId: lead.organizationId,
      leadId: lead.id,
      type: event.type,
      fromStatus: event.fromStatus ?? null,
      toStatus: event.toStatus ?? null,
      lostReason: event.lostReason ?? null,
      assigneeUserId: event.assigneeUserId ?? null,
      actorUserId: event.actorUserId,
      occurredAt: event.at,
    },
  );
}

/** Why a member cannot be given a lead or a viewing (LEAD-010, LEAD-011, TRK-010). */
export const MemberCondition = {
  MembershipActive: 'membership_active',
  RolePermitsLeadWork: 'role_permits_lead_work',
  AccountActive: 'account_active',
  LicenceValid: 'licence_valid',
  OrganizationActive: 'organization_active',
} as const;
export type MemberCondition = (typeof MemberCondition)[keyof typeof MemberCondition];

/**
 * Who may be given a lead: an active member of the organization, in an
 * active account, holding a role that permits lead work, and holding a
 * valid practising licence where the market licenses agents. Evaluated at
 * the moment of assignment, never cached.
 */
@Injectable()
export class LeadWorkers {
  constructor(
    private readonly organizations: OrganizationQueries,
    private readonly licences: AgentLicences,
    private readonly accounts: AccountDirectory,
  ) {}

  async unmetConditions(
    manager: EntityManager,
    organizationId: string,
    userId: string,
    at: Date,
  ): Promise<MemberCondition[]> {
    const unmet: MemberCondition[] = [];
    const standing = await this.organizations.standingOf(manager, organizationId);
    if (standing?.status !== OrganizationStatus.Active) {
      unmet.push(MemberCondition.OrganizationActive);
    }
    const membership = (await activeMembersOf(manager, organizationId)).find(
      (member) => member.userId === userId,
    );
    if (!membership) {
      unmet.push(MemberCondition.MembershipActive);
    } else if (!LEAD_WORK_ROLES.includes(membership.role)) {
      unmet.push(MemberCondition.RolePermitsLeadWork);
    }
    if (!(await this.accounts.activeAmong(manager, [userId])).has(userId)) {
      unmet.push(MemberCondition.AccountActive);
    }
    if (standing === null || requiresPractisingLicence(standing)) {
      const licence = await this.licences.statusOf(manager, organizationId, userId, at);
      if (licence !== LicenceStatus.Valid) {
        unmet.push(MemberCondition.LicenceValid);
      }
    }
    return unmet;
  }

  /** Every member who could be given a lead now, in a stable order: when they joined. */
  async eligible(manager: EntityManager, organizationId: string, at: Date): Promise<string[]> {
    const members = await activeMembersOf(manager, organizationId);
    const eligible: string[] = [];
    for (const member of members) {
      if ((await this.unmetConditions(manager, organizationId, member.userId, at)).length === 0) {
        eligible.push(member.userId);
      }
    }
    return eligible;
  }

  async ensureEligible(
    manager: EntityManager,
    organizationId: string,
    userId: string,
    at: Date,
  ): Promise<void> {
    const unmet = await this.unmetConditions(manager, organizationId, userId, at);
    if (unmet.length > 0) {
      throw ineligible(unmet);
    }
  }
}

export function ineligible(unmet: readonly string[]): AppError {
  return new AppError(
    ErrorCode.ASSIGNEE_NOT_ELIGIBLE,
    'That person cannot be given this work: every unmet condition is listed.',
    { unmetConditions: [...new Set(unmet)] },
  );
}

/**
 * The market's rules for contact details (LEAD-023, LEAD-025): when a
 * listing's contact details may be disclosed, and what is done with contact
 * details written into an enquiry or a message. A market is a country.
 */
@Injectable()
export class ContactPolicies {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  disclosurePointFor(countryCode: string | null): ContactDisclosurePoint {
    const configured = countryCode
      ? this.config.leads.contactDisclosurePoints[countryCode]
      : undefined;
    return configured ?? this.config.leads.contactDisclosureDefault;
  }

  textPolicyFor(countryCode: string | null): ContactTextPolicy {
    const configured = countryCode ? this.config.leads.contactTextPolicies[countryCode] : undefined;
    return configured ?? this.config.leads.contactTextDefault;
  }

  /**
   * Applies the market's policy to free text. `mask` stores and shows the
   * text with each finding replaced; `warn` keeps it and tells the writer;
   * `allow` keeps it. The original of a masked text is not kept anywhere.
   */
  apply(
    text: string,
    countryCode: string | null,
  ): { readonly stored: string; readonly check: ContactTextCheck } {
    return this.applyPolicy(text, this.textPolicyFor(countryCode));
  }

  /** As `apply`, under a policy the surface itself decides rather than the market. */
  applyPolicy(
    text: string,
    policy: ContactTextPolicy,
  ): { readonly stored: string; readonly check: ContactTextCheck } {
    const scan = scanForContactDetails(text);
    if (!scan.detected || policy === ContactTextPolicy.Allow) {
      return { stored: text, check: { policy, detected: scan.detected, warning: null } };
    }
    if (policy === ContactTextPolicy.Mask) {
      return {
        stored: scan.masked,
        check: {
          policy,
          detected: true,
          warning: `Contact details were removed and replaced with "${CONTACT_MASK}". Keep arrangements in this conversation.`,
        },
      };
    }
    return {
      stored: text,
      check: {
        policy,
        detected: true,
        warning:
          'This text appears to contain contact details. Arrangements kept in this conversation are recorded and protected.',
      },
    };
  }
}
