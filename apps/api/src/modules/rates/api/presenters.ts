import {
  asIsoDate,
  asIsoDateTime,
  asCurrencyCode,
  asTimeZoneId,
  asUuid,
  money,
  type AvailabilityDayView,
  type CancellationPolicyView,
  type CursorPage,
  type NightResolutionView,
  type PublicAvailabilityView,
  type RatePlanView,
  type TaxRuleView,
  type UnitAvailabilityView,
} from '@officialjwise/property-booking-contracts';
import type { PublicAvailability, UnitAvailability } from '../application/availability.use-cases';
import { PRECEDENCE_RULE } from '../application/rate-plan.use-cases';
import type { NightResolution } from '../domain/stay-pricing';
import type {
  CancellationPolicyEntity,
  RatePlanEntity,
  TaxRuleEntity,
} from '../infrastructure/rate.entities';

export function presentPolicy(policy: CancellationPolicyEntity): CancellationPolicyView {
  return {
    id: asUuid(policy.policyId),
    organizationId: asUuid(policy.organizationId),
    version: policy.version,
    name: policy.name,
    text: policy.wording,
    tiers: policy.tiers.map((tier) => ({
      daysBeforeArrival: tier.daysBeforeArrival,
      refundPercent: tier.refundPercent,
    })),
    createdAt: asIsoDateTime(policy.createdAt),
  };
}

export function presentRatePlan(plan: RatePlanEntity): RatePlanView {
  return {
    id: asUuid(plan.id),
    organizationId: asUuid(plan.organizationId),
    unitId: asUuid(plan.unitId),
    name: plan.name,
    currency: asCurrencyCode(plan.currency),
    baseAmountMinor: Number(plan.baseAmountMinor),
    occupancyBasis: plan.occupancyBasis,
    cancellationPolicyId: asUuid(plan.cancellationPolicyId),
    activeFrom: asIsoDate(plan.activeFrom),
    activeUntil: plan.activeUntil === null ? null : asIsoDate(plan.activeUntil),
    status: plan.status,
    overrides: plan.overrides.map((override) => ({
      kind: override.kind,
      startsOn: asIsoDate(override.startsOn),
      endsBefore: asIsoDate(override.endsBefore),
      weekdays: override.weekdays === null ? null : [...override.weekdays],
      amountMinor: override.amountMinor,
    })),
    charges: plan.charges.map((charge) => ({
      code: charge.code,
      label: charge.label,
      basis: charge.basis,
      amountMinor: charge.amountMinor,
      basisPoints: charge.basisPoints,
    })),
    version: plan.version,
    createdAt: asIsoDateTime(plan.createdAt),
    updatedAt: asIsoDateTime(plan.updatedAt),
  };
}

export function presentNight(plan: RatePlanEntity, night: NightResolution): NightResolutionView {
  return {
    date: asIsoDate(night.date),
    ratePlanId: asUuid(plan.id),
    ratePlanVersion: plan.version,
    amount: money(night.amountMinor, plan.currency),
    source: night.source,
    overrideIndex: night.overrideId === null ? null : Number(night.overrideId),
    considered: night.considered.map((item) => ({
      index: Number(item.id),
      kind: item.kind,
      covers: item.covers,
      chosen: item.chosen,
    })),
    precedence: PRECEDENCE_RULE,
  };
}

export function presentTaxRule(rule: TaxRuleEntity): TaxRuleView {
  return {
    id: asUuid(rule.id),
    countryCode: rule.countryCode,
    name: rule.name,
    basisPoints: rule.basisPoints,
    mode: rule.mode,
    base: rule.base,
    activeFrom: asIsoDate(rule.activeFrom),
    activeUntil: rule.activeUntil === null ? null : asIsoDate(rule.activeUntil),
    createdAt: asIsoDateTime(rule.createdAt),
  };
}

export function presentUnitAvailability(availability: UnitAvailability): UnitAvailabilityView {
  return {
    unitId: asUuid(availability.unitId),
    timeZone: asTimeZoneId(availability.timeZone),
    horizonEnd: asIsoDate(availability.horizonEnd),
    days: availability.days.map((day): AvailabilityDayView => ({
      date: asIsoDate(day.date),
      maintained: day.maintained,
      capacity: day.capacity,
      available: day.availableCount,
      closed: day.closed,
      minStay: day.minStay,
      maxStay: day.maxStay,
      closedToArrival: day.closedToArrival,
      closedToDeparture: day.closedToDeparture,
    })),
  };
}

export function presentPublicAvailability(
  availability: PublicAvailability,
): PublicAvailabilityView {
  return {
    listingId: asUuid(availability.listingId),
    timeZone: asTimeZoneId(availability.timeZone),
    days: availability.days.map((day) => ({
      date: asIsoDate(day.date),
      available: day.available,
      unitsLeft: day.unitsLeft,
    })),
  };
}

export function presentPage<Row, View>(
  page: CursorPage<Row>,
  present: (row: Row) => View,
): CursorPage<View> {
  return { items: page.items.map(present), pageInfo: page.pageInfo };
}
