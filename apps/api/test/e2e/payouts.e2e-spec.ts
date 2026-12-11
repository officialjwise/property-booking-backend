import {
  ErrorCode,
  OrganizationRole,
  PayoutMethod,
  type PayoutBeneficiaryView,
} from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { addMember, createOrganization, person } from '../support/organization-flows';

const DETAILS = {
  method: PayoutMethod.MobileMoney,
  accountHolder: 'Ama Owusu',
  institutionCode: 'MTN',
  accountNumber: '233244123456',
};

/**
 * Payout details over HTTP (PAY-049): an administrator, freshly
 * re-authenticated, under an `Idempotency-Key`; the account number is never
 * returned; anyone outside the organization is told nothing.
 */
describe('payout beneficiary (PAY-049, e2e)', () => {
  let harness: HttpApplicationHarness;
  let admin: string;
  let agent: string;
  let outsider: string;
  let organizationId: string;

  const http = () => harness.http();
  const path = () => api(`/organizations/${organizationId}/payout-beneficiary`);

  beforeAll(async () => {
    // The guest-payment path, dormant since ADR-0010, proven as it was built.
    harness = await bootHttpApplication('2027-03-01T09:00:00.000Z', { guestPayments: true });
  });
  afterAll(async () => {
    await harness.close();
  });
  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    const founder = await person(harness, 'admin@owusu.test');
    organizationId = await createOrganization(harness, founder);
    const member = await person(harness, 'agent@owusu.test');
    await addMember(harness, founder, organizationId, member, OrganizationRole.Agent);
    admin = `Bearer ${founder.accessToken}`;
    agent = `Bearer ${member.accessToken}`;
    outsider = `Bearer ${(await person(harness, 'someone@else.test')).accessToken}`;
  });

  it('sets the details once per key, and never returns the account number', async () => {
    const missing = await http().put(path()).set('Authorization', admin).send(DETAILS).expect(400);
    expect(missing.body.error.code).toBe(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);

    const set = await http()
      .put(path())
      .set('Authorization', admin)
      .set('Idempotency-Key', 'beneficiary-e2e-1')
      .send(DETAILS)
      .expect(200);
    const view = set.body as PayoutBeneficiaryView;
    expect(view).toEqual({
      organizationId,
      version: 1,
      method: PayoutMethod.MobileMoney,
      accountHolder: 'Ama Owusu',
      institutionCode: 'MTN',
      accountEnding: '3456',
      createdAt: '2027-03-01T09:00:00.000Z',
      payoutsSuspended: true,
    });
    expect(JSON.stringify(set.body)).not.toContain(DETAILS.accountNumber);

    // The same request again is the same answer, not a second version.
    const replay = await http()
      .put(path())
      .set('Authorization', admin)
      .set('Idempotency-Key', 'beneficiary-e2e-1')
      .send(DETAILS)
      .expect(200);
    expect(replay.body).toEqual(set.body);
    expect((await http().get(path()).set('Authorization', admin).expect(200)).body).toEqual(view);
    const [count] = await harness.dataSource.query<Array<{ count: number }>>(
      'SELECT count(*)::int AS count FROM payout_beneficiaries',
    );
    expect(count!.count).toBe(1);

    for (const body of [
      { ...DETAILS, accountNumber: '23324412345A' },
      { ...DETAILS, accountNumber: '12345' },
      { ...DETAILS, method: 'cash' },
      { ...DETAILS, cardNumber: '4111111111111111' },
    ]) {
      const refused = await http()
        .put(path())
        .set('Authorization', admin)
        .set('Idempotency-Key', `beneficiary-e2e-${JSON.stringify(body).length}-${body.method}`)
        .send(body)
        .expect(422);
      expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    }
  });

  it('refuses a member who is not an administrator, conceals the organization from outsiders, and asks for a fresh re-authentication', async () => {
    const refused = await http()
      .put(path())
      .set('Authorization', agent)
      .set('Idempotency-Key', 'beneficiary-e2e-agent')
      .send(DETAILS)
      .expect(403);
    expect(refused.body.error.code).toBe(ErrorCode.FORBIDDEN);
    await http().get(path()).set('Authorization', agent).expect(403);
    const hidden = await http().get(path()).set('Authorization', outsider).expect(404);
    expect(hidden.body.error.code).toBe(ErrorCode.NOT_FOUND);
    await http()
      .put(path())
      .set('Authorization', outsider)
      .set('Idempotency-Key', 'beneficiary-e2e-outsider')
      .send(DETAILS)
      .expect(404);

    harness.clock.advanceMinutes(6);
    const stale = await http()
      .put(path())
      .set('Authorization', admin)
      .set('Idempotency-Key', 'beneficiary-e2e-stale')
      .send(DETAILS)
      .expect(403);
    expect(stale.body.error.code).toBe(ErrorCode.STEP_UP_REQUIRED);
    const [count] = await harness.dataSource.query<Array<{ count: number }>>(
      'SELECT count(*)::int AS count FROM payout_beneficiaries',
    );
    expect(count!.count).toBe(0);
  });
});
