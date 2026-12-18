import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ReferralConversionKind } from '@officialjwise/property-booking-contracts';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AccountDirectory } from '@/modules/identity/public';
import { activeMembersAmong } from '@/modules/organizations/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { PlatformSettings } from '@/modules/settings/public';
import { conversionRefusal, lastTouch, termsInForce } from '../domain/referral-rules';
import { PartnerEntity } from '../infrastructure/partner.entities';

/** A conversion as the domain event that announced it describes it. */
export interface Conversion {
  readonly kind: ReferralConversionKind;
  /** The enquiry's, viewing's or booking's id. */
  readonly id: string;
  /** The person who converted: the seeker or the guest. */
  readonly userId: string;
  /** The organization whose listing converted. */
  readonly organizationId: string;
  readonly at: Date;
}

/** Each kind's domain event, and where its payload names the person who converted. */
const TRIGGERS: ReadonlyArray<{
  readonly eventType: string;
  readonly kind: ReferralConversionKind;
  readonly id: string;
  readonly user: string;
}> = [
  {
    eventType: 'lead.enquiry_received',
    kind: ReferralConversionKind.Enquiry,
    id: 'enquiryId',
    user: 'seekerUserId',
  },
  {
    eventType: 'viewing.confirmed',
    kind: ReferralConversionKind.Viewing,
    id: 'viewingId',
    user: 'seekerUserId',
  },
  {
    eventType: 'booking.accepted',
    kind: ReferralConversionKind.Booking,
    id: 'bookingId',
    user: 'guestUserId',
  },
];

/**
 * PRT-017 to PRT-019, PRT-022, INV-E6: credits a conversion to the partner
 * whose link brought the person, by last touch.
 *
 * - **Last touch.** Of the person's counted arrivals that were theirs by
 *   the conversion and whose window had not closed, the latest. Only that
 *   arrival's partner can be credited. When its terms do not count this
 *   kind, or its contract is not in force, nobody is: an earlier partner's
 *   touch is never promoted in its place, so the model is the same for
 *   every conversion.
 * - **Excluded at the conversion too.** A person who holds a platform role,
 *   or belongs to the organization whose listing converted, credits nobody,
 *   whatever brought them.
 * - **Once.** The domain event is delivered at least once, possibly by two
 *   nodes together. `referral_attributions_once` holds one credit per
 *   conversion in the database; the read before the insert only saves a
 *   round trip, and a race it misses is refused by the constraint and ends
 *   here as already credited.
 *
 * Referral tracking off, an event is not attributed, and is not attributed
 * later either: tracking is behind [GATE-DPIA] and records nothing while off.
 */
@Injectable()
export class ReferralAttribution implements OnModuleInit {
  private readonly logger = new Logger(ReferralAttribution.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
    private readonly accounts: AccountDirectory,
    private readonly settings: PlatformSettings,
  ) {}

  onModuleInit(): void {
    for (const trigger of TRIGGERS) {
      this.registry.register(trigger.eventType, (event) =>
        this.attribute(conversionFrom(trigger, event)),
      );
    }
  }

  async attribute(conversion: Conversion): Promise<void> {
    // On in the environment and not switched off, at the conversion (ADM-030).
    if (!(await this.settings.featureOn('referralTracking'))) {
      return;
    }
    try {
      await this.dataSource.transaction((manager) => this.credit(manager, conversion));
    } catch (error) {
      if (creditedAlready(error)) {
        return;
      }
      throw error;
    }
  }

  private async credit(manager: EntityManager, conversion: Conversion): Promise<void> {
    const [credited] = await manager.query<Array<{ id: string }>>(
      `SELECT id FROM referral_attributions WHERE conversion_kind = $1 AND conversion_id = $2`,
      [conversion.kind, conversion.id],
    );
    if (credited !== undefined) {
      return;
    }
    const arrivals = await manager.query<
      Array<{
        id: string;
        partner_id: string;
        arrived_at: Date;
        claimed_at: Date;
        expires_at: Date;
      }>
    >(
      `SELECT id, partner_id, arrived_at, claimed_at, expires_at FROM referral_arrivals
        WHERE user_id = $1 AND exclusion IS NULL
          AND arrived_at < $2 AND claimed_at <= $2 AND expires_at >= $2`,
      [conversion.userId, conversion.at],
    );
    const touch = lastTouch(
      arrivals.map((row) => ({
        id: row.id,
        partnerId: row.partner_id,
        arrivedAt: row.arrived_at,
        claimedAt: row.claimed_at,
        expiresAt: row.expires_at,
      })),
      conversion.at,
    );
    if (touch === null) {
      return;
    }
    const partner = await manager
      .getRepository(PartnerEntity)
      .findOneOrFail({ where: { id: touch.partnerId } });
    const terms = termsInForce(
      (
        await manager.query<Array<{ version: number; conversion_kind: string; approved_at: Date }>>(
          `SELECT version, conversion_kind, approved_at FROM partner_referral_terms
            WHERE partner_id = $1`,
          [partner.id],
        )
      ).map((row) => ({
        version: row.version,
        kind: row.conversion_kind as ReferralConversionKind,
        approvedAt: row.approved_at,
      })),
      conversion.at,
    );
    const members = await activeMembersAmong(manager, conversion.organizationId, [
      conversion.userId,
    ]);
    const refusal = conversionRefusal({
      kind: conversion.kind,
      convertedAt: conversion.at,
      converterInternal: await this.accounts.holdsPlatformRole(manager, conversion.userId),
      converterInOrganization: members.has(conversion.userId),
      partner,
      countedKind: terms?.kind ?? null,
    });
    if (refusal !== null || terms === null) {
      // Counted for nobody. Not an error: the report shows only credits.
      this.logger.log({
        msg: 'conversion credited to no partner',
        kind: conversion.kind,
        reason: refusal ?? 'no_terms',
      });
      return;
    }
    await manager.query(
      `INSERT INTO referral_attributions
         (id, conversion_kind, conversion_id, converted_at, arrival_id, partner_id,
          terms_version, attributed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        randomUUID(),
        conversion.kind,
        conversion.id,
        conversion.at,
        touch.id,
        partner.id,
        terms.version,
        this.clock.now(),
      ],
    );
  }
}

function conversionFrom(trigger: (typeof TRIGGERS)[number], event: OutboxEventEntity): Conversion {
  const { payload } = event;
  const id = payload[trigger.id];
  const userId = payload[trigger.user];
  const organizationId = payload['organizationId'];
  const at = payload['at'];
  if (
    typeof id !== 'string' ||
    typeof userId !== 'string' ||
    typeof organizationId !== 'string' ||
    typeof at !== 'string'
  ) {
    // Thrown, so the outbox retries and then holds it as dead: never guessed.
    throw new Error(`${trigger.eventType} carries no ${trigger.id}, ${trigger.user} or at`);
  }
  return { kind: trigger.kind, id, userId, organizationId, at: new Date(at) };
}

/** The race the read missed, refused by INV-E6's constraint. */
function creditedAlready(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const driverError = error.driverError as { code?: string; constraint?: string } | undefined;
  return driverError?.code === '23505' && driverError.constraint === 'referral_attributions_once';
}
