import type { ChargeBasisValue, LocalDate, OverrideKind } from './stay-pricing';
import { addDays } from './stay-pricing';

export interface OverrideInput {
  readonly kind: OverrideKind;
  readonly startsOn: LocalDate;
  readonly endsBefore: LocalDate;
  readonly weekdays: readonly number[] | null;
  readonly amountMinor: number;
}

export interface ChargeInput {
  readonly code: string;
  readonly label: string;
  readonly basis: ChargeBasisValue;
  readonly amountMinor: number | null;
  readonly basisPoints: number | null;
}

export interface PlanProblem {
  readonly field: string;
  readonly rule: string;
  readonly message: string;
}

/**
 * What is wrong with a rate plan's dates, overrides and charges, every
 * problem at once. RATE-001, RATE-004, RATE-009, RATE-010. The schema
 * checks the same shapes again, so a plan that passes here and fails there
 * is a bug, not a gap.
 */
export function planProblems(plan: {
  readonly activeFrom: LocalDate;
  readonly activeUntil: LocalDate | null;
  readonly overrides: readonly OverrideInput[];
  readonly charges: readonly ChargeInput[];
}): PlanProblem[] {
  const problems: PlanProblem[] = [];
  if (plan.activeUntil !== null && plan.activeUntil <= plan.activeFrom) {
    problems.push({
      field: 'activeUntil',
      rule: 'after',
      message:
        'activeUntil must be after activeFrom: it is the first night the plan no longer prices',
    });
  }
  plan.overrides.forEach((override, index) => {
    const field = `overrides[${index}]`;
    if (override.endsBefore <= override.startsOn) {
      problems.push({
        field: `${field}.endsBefore`,
        rule: 'after',
        message: 'endsBefore must be after startsOn',
      });
    } else if (override.kind === 'date' && override.endsBefore !== addDays(override.startsOn, 1)) {
      problems.push({
        field: `${field}.endsBefore`,
        rule: 'one_night',
        message: 'a date override covers one night: endsBefore is the day after startsOn',
      });
    }
    if (override.kind === 'weekday') {
      const days = override.weekdays ?? [];
      if (
        days.length === 0 ||
        new Set(days).size !== days.length ||
        days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)
      ) {
        problems.push({
          field: `${field}.weekdays`,
          rule: 'weekdays',
          message: 'a weekday override names distinct ISO weekdays, 1 Monday to 7 Sunday',
        });
      }
    } else if (override.weekdays !== null) {
      problems.push({
        field: `${field}.weekdays`,
        rule: 'null',
        message: 'only a weekday override names weekdays',
      });
    }
  });
  const codes = new Set<string>();
  plan.charges.forEach((charge, index) => {
    const field = `charges[${index}]`;
    if (codes.has(charge.code)) {
      problems.push({
        field: `${field}.code`,
        rule: 'unique',
        message: 'each charge has its own code',
      });
    }
    codes.add(charge.code);
    if (charge.basis === 'percentage_of_accommodation') {
      if (charge.basisPoints === null || charge.amountMinor !== null) {
        problems.push({
          field: `${field}.basisPoints`,
          rule: 'percentage',
          message: 'a percentage charge names basisPoints and no amountMinor',
        });
      }
    } else if (charge.amountMinor === null || charge.basisPoints !== null) {
      problems.push({
        field: `${field}.amountMinor`,
        rule: 'amount',
        message: 'a fixed charge names amountMinor and no basisPoints',
      });
    }
  });
  return problems;
}
