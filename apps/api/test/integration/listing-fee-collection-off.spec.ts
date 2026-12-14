import { ErrorCode, PlatformRole } from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { feeAdministrator, scheduleFee } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { staffPerson } from '../support/organization-flows';

const FEE_START = '2027-03-14T09:00:00.000Z';

/**
 * FEE-017, the product owner's answer of 2026-12-13: a listing fee is not
 * scheduled while fee collection is switched off, as it is in production
 * until [GATE-PSP]. The schedule is append-only and a fee is more than zero,
 * so a fee scheduled then could never be withdrawn: it would stop
 * publication at once and withdraw what it covers a month later, with
 * nobody able to pay. Refused in the use case, with its own code, before
 * anything is written.
 */
describe('scheduling a fee while fee collection is off (FEE-017)', () => {
  let harness: ApplicationHarness;

  beforeAll(async () => {
    harness = await bootApplication(FEE_START, { payments: false });
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(FEE_START);
  });

  it('is refused LISTING_FEE_COLLECTION_OFF, for a platform administrator freshly re-authenticated, and nothing is written', async () => {
    const administrator = await feeAdministrator(harness);
    await expect(scheduleFee(harness, administrator, 150_00)).rejects.toMatchObject({
      code: ErrorCode.LISTING_FEE_COLLECTION_OFF,
    });
    await expect(
      scheduleFee(harness, administrator, 150_00, {
        effectiveFrom: new Date('2027-06-01T00:00:00.000Z'),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.LISTING_FEE_COLLECTION_OFF });
    const counts = await harness.dataSource.query<Array<{ fees: number; audits: number }>>(
      `SELECT (SELECT count(*)::int FROM listing_fees) AS fees,
              (SELECT count(*)::int FROM audit_events WHERE action LIKE 'listing_fee.%') AS audits`,
    );
    expect(counts).toEqual([{ fees: 0, audits: 0 }]);
  });

  it('still refuses anyone who may not set a fee as forbidden, before saying collection is off', async () => {
    const finance = await staffPerson(harness, 'finance@platform.test', [
      PlatformRole.FinanceOperator,
    ]);
    await expect(scheduleFee(harness, finance, 150_00)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
  });
});
