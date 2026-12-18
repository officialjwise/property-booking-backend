import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  PlatformRole,
  type AdChargeUnit,
  type AdPlacement,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, validationFailed } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { Ledger } from '@/modules/ledger/public';
import { PlatformSettings } from '@/modules/settings/public';
import { PLACEMENTS, type PlacementDefinition } from '../domain/advertising-rules';
import { AdPlacementRateEntity } from '../infrastructure/advertising.entities';

const SETTING = { type: 'platform_setting' } as const;

/** A slot, with the maximum this deployment applies to its surface. */
export interface PlacementTerms extends PlacementDefinition {
  readonly maximumSharePercent: number | null;
}

export interface AdPlacementCatalogueRecord {
  readonly placements: readonly PlacementTerms[];
  readonly rates: readonly AdPlacementRateEntity[];
}

/**
 * The rate in force for a placement, unit and currency at an instant: the
 * latest whose `effectiveFrom` has come. Null when the slot is not priced
 * in that currency (ADS-010).
 */
export async function rateInForce(
  manager: EntityManager,
  placement: AdPlacement,
  chargeUnit: AdChargeUnit,
  currency: string,
  at: Date,
): Promise<AdPlacementRateEntity | null> {
  return manager
    .getRepository(AdPlacementRateEntity)
    .createQueryBuilder('rate')
    .where('rate.placement = :placement', { placement })
    .andWhere('rate.charge_unit = :chargeUnit', { chargeUnit })
    .andWhere('rate.currency = :currency', { currency })
    .andWhere('rate.effective_from <= :at', { at })
    .orderBy('rate.effective_from', 'DESC')
    .getOne();
}

/** `GET /ad-placements`. ADS-009, ADS-010: the slots, their maxima and the prices in force. Public. */
@Injectable()
export class GetAdPlacementCatalogueUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(): Promise<AdPlacementCatalogueRecord> {
    const rates = await this.dataSource.manager
      .getRepository(AdPlacementRateEntity)
      .createQueryBuilder('rate')
      .distinctOn(['rate.placement', 'rate.charge_unit', 'rate.currency'])
      .where('rate.effective_from <= :at', { at: this.clock.now() })
      .orderBy('rate.placement')
      .addOrderBy('rate.charge_unit')
      .addOrderBy('rate.currency')
      .addOrderBy('rate.effective_from', 'DESC')
      .getMany();
    // SEA-022: search's cap in force now, which campaigns share (ADM-028).
    const searchCap = await this.settings.wholeNumber('search.promoted_max_percent');
    return {
      placements: PLACEMENTS.map((definition) => ({
        ...definition,
        maximumSharePercent: definition.sharesSearchCap ? searchCap : null,
      })),
      rates,
    };
  }
}

export interface CreateRateInput {
  readonly placement: AdPlacement;
  readonly chargeUnit: AdChargeUnit;
  readonly priceMinor: number;
  readonly currency: string;
  readonly effectiveFrom: Date;
  readonly reason: string;
}

/**
 * `POST /admin/ad-placement-rates`. ADS-010. A platform administrator, in
 * person, prices a slot from an instant on. A price never applies to a
 * campaign already created, so it cannot take effect in the past.
 */
@Injectable()
export class CreateAdPlacementRateUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly ledger: Ledger,
  ) {}

  async execute(subject: UserSubject, input: CreateRateInput): Promise<AdPlacementRateEntity> {
    this.authorization.ensure(subject, Action.AdPlacementRateCreate, SETTING);
    const now = this.clock.now();
    if (input.effectiveFrom < now) {
      throw validationFailed([
        {
          field: 'effectiveFrom',
          rule: 'notInPast',
          message:
            'effectiveFrom must not be in the past: a price applies to campaigns created from then',
        },
      ]);
    }
    return this.dataSource.transaction(async (manager) => {
      await this.ledger.exponent(manager, input.currency);
      const rate = manager.getRepository(AdPlacementRateEntity).create({
        id: randomUUID(),
        placement: input.placement,
        chargeUnit: input.chargeUnit,
        currency: input.currency,
        priceMinor: String(input.priceMinor),
        effectiveFrom: input.effectiveFrom,
        reason: input.reason,
        createdBy: subject.userId,
        createdAt: now,
      });
      try {
        await manager.getRepository(AdPlacementRateEntity).insert(rate);
      } catch (error) {
        const code = (error as { driverError?: { code?: string } }).driverError?.code;
        if (code === '23505') {
          throw new AppError(
            ErrorCode.CONFLICT,
            'That placement, unit and currency already has a price from that instant.',
          );
        }
        throw error;
      }
      await this.audit.record(
        {
          action: AuditAction.AdPlacementRateAdded,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Administrator,
          organizationId: null,
          targetType: 'ad_placement_rate',
          targetId: rate.id,
          reason: input.reason,
          metadata: {
            placement: input.placement,
            chargeUnit: input.chargeUnit,
            currency: input.currency,
            priceMinor: input.priceMinor,
            effectiveFrom: input.effectiveFrom.toISOString(),
          },
        },
        manager,
      );
      return rate;
    });
  }
}
