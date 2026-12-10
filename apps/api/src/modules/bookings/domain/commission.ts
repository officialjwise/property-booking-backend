import {
  CommissionBasis,
  StayLineKind,
  type StayPriceSnapshot,
} from '@officialjwise/property-booking-contracts';
import { splitByBasisPoints } from '@/modules/ledger/public';

/** What the selling agency earns from the host under its mandate, as the version in force said. */
export type AgencyCommission =
  | { readonly basis: typeof CommissionBasis.Percentage; readonly rateBasisPoints: number }
  | {
      readonly basis: typeof CommissionBasis.FixedAmount;
      readonly amountMinor: number;
      readonly currency: string;
    };

export interface CommissionInputs {
  /** The verified amount: the booking's total, in its currency. */
  readonly totalMinor: number;
  readonly currency: string;
  /** Tax in the total, additive or included: held for the authority, never commissioned. */
  readonly taxMinor: number;
  /** The platform's rate under the seller's commercial terms in force. */
  readonly platformRateBasisPoints: number;
  /** Null when the host sells its own stay. */
  readonly agency: AgencyCommission | null;
}

export interface CommissionSplit {
  readonly taxMinor: number;
  /** The total less tax: what every rate applies to. */
  readonly baseMinor: number;
  readonly platformMinor: number;
  readonly agencyMinor: number;
  readonly hostMinor: number;
}

export type CommissionResult =
  | { readonly split: CommissionSplit; readonly problem?: undefined }
  | { readonly split?: undefined; readonly problem: string };

/** Tax the snapshot carries: additive lines, and tax shown inside a line, never added twice. */
export function taxIn(snapshot: StayPriceSnapshot): number {
  const additive = snapshot.lines
    .filter((line) => line.kind === StayLineKind.Tax)
    .reduce((sum, line) => sum + line.amount.amountMinor, 0);
  const included = snapshot.includedTaxes.reduce((sum, line) => sum + line.amount.amountMinor, 0);
  return additive + included;
}

/**
 * PAY-038: the total less tax is split by the platform's rate and the
 * agency's commission, and the host has the rest. The parts are integers
 * that add up to the total exactly; no minor unit is lost or made. A split
 * that cannot be made from the terms is a problem for finance, never a guess.
 */
export function splitCommission(inputs: CommissionInputs): CommissionResult {
  const { totalMinor, taxMinor } = inputs;
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
    return { problem: `the total ${totalMinor} is not a positive integer` };
  }
  if (!Number.isSafeInteger(taxMinor) || taxMinor < 0 || taxMinor > totalMinor) {
    return { problem: `the tax ${taxMinor} is not within the total` };
  }
  const baseMinor = totalMinor - taxMinor;
  const platformRate = inputs.platformRateBasisPoints;
  const agency = inputs.agency;
  try {
    if (agency === null) {
      const [platformMinor, hostMinor] = splitByBasisPoints(baseMinor, [platformRate]);
      return {
        split: {
          taxMinor,
          baseMinor,
          platformMinor: platformMinor!,
          agencyMinor: 0,
          hostMinor: hostMinor!,
        },
      };
    }
    if (agency.basis === CommissionBasis.Percentage) {
      const [platformMinor, agencyMinor, hostMinor] = splitByBasisPoints(baseMinor, [
        platformRate,
        agency.rateBasisPoints,
      ]);
      return {
        split: {
          taxMinor,
          baseMinor,
          platformMinor: platformMinor!,
          agencyMinor: agencyMinor!,
          hostMinor: hostMinor!,
        },
      };
    }
    if (agency.currency !== inputs.currency) {
      return {
        problem: `the agency's fixed commission is in ${agency.currency}, the booking in ${inputs.currency}`,
      };
    }
    const [platformMinor, rest] = splitByBasisPoints(baseMinor, [platformRate]);
    if (!Number.isSafeInteger(agency.amountMinor) || agency.amountMinor < 0) {
      return { problem: `the agency's fixed commission ${agency.amountMinor} is not an amount` };
    }
    if (agency.amountMinor > rest!) {
      return { problem: "the agency's fixed commission is more than is left after the platform's" };
    }
    return {
      split: {
        taxMinor,
        baseMinor,
        platformMinor: platformMinor!,
        agencyMinor: agency.amountMinor,
        hostMinor: rest! - agency.amountMinor,
      },
    };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : 'the rates cannot be applied' };
  }
}
