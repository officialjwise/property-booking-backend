import { AuditAction } from '@officialjwise/property-booking-contracts';
import type { DataSource } from 'typeorm';
import { runWithContext } from '../../src/common/correlation/request-context';
import { AuditService } from '../../src/modules/audit/application/audit.service';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { closeTestDataSource, getTestDataSource, truncateAll } from '../database-harness';

/**
 * ADM-004 and ADM-005. The audit trail is the record of who did what, so the
 * two properties that matter are: it commits with the change it describes,
 * and nobody can rewrite it afterwards.
 */
describe('audit trail', () => {
  let dataSource: DataSource;
  let audit: AuditService;

  beforeAll(async () => {
    dataSource = await getTestDataSource();
    audit = new AuditService(dataSource);
  });

  beforeEach(async () => {
    await truncateAll(dataSource);
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  it('records an event with the correlation id from the request context', async () => {
    await runWithContext({ correlationId: 'corr-123', userId: undefined }, async () => {
      await audit.record({
        action: AuditAction.ListingPublished,
        targetType: 'listing',
        targetId: 'listing-1',
      });
    });

    const rows = await dataSource.getRepository(AuditEventEntity).find();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.correlationId).toBe('corr-123');
    expect(rows[0]?.action).toBe('listing.published');
    expect(rows[0]?.actorType).toBe('system');
  });

  it('picks up the acting user and organization from the context', async () => {
    await runWithContext(
      {
        correlationId: 'corr-2',
        userId: '11111111-1111-4111-8111-111111111111',
        organizationId: '22222222-2222-4222-8222-222222222222',
      },
      async () => {
        await audit.record({
          action: AuditAction.MandateRevoked,
          targetType: 'mandate',
          targetId: 'mandate-9',
          reason: 'owner requested',
        });
      },
    );

    const row = await dataSource.getRepository(AuditEventEntity).findOneByOrFail({
      targetId: 'mandate-9',
    });
    expect(row.actorType).toBe('user');
    expect(row.actorId).toBe('11111111-1111-4111-8111-111111111111');
    expect(row.organizationId).toBe('22222222-2222-4222-8222-222222222222');
    expect(row.reason).toBe('owner requested');
  });

  it('commits with the transaction it belongs to', async () => {
    await dataSource.transaction(async (manager) => {
      await audit.record(
        { action: AuditAction.ListingPublished, targetType: 'listing', targetId: 'in-tx' },
        manager,
      );
    });

    expect(await dataSource.getRepository(AuditEventEntity).countBy({ targetId: 'in-tx' })).toBe(1);
  });

  it('disappears with the transaction when it rolls back', async () => {
    // An audit entry describing something that did not happen is worse than
    // no audit entry at all.
    await expect(
      dataSource.transaction(async (manager) => {
        await audit.record(
          { action: AuditAction.ListingPublished, targetType: 'listing', targetId: 'rolled-back' },
          manager,
        );
        throw new Error('deliberate rollback');
      }),
    ).rejects.toThrow('deliberate rollback');

    expect(
      await dataSource.getRepository(AuditEventEntity).countBy({ targetId: 'rolled-back' }),
    ).toBe(0);
  });

  describe('append-only enforcement', () => {
    beforeEach(async () => {
      await audit.record({
        action: AuditAction.LedgerPosted,
        targetType: 'ledger',
        targetId: 'posting-1',
      });
    });

    it('refuses an UPDATE, including from the application connection', async () => {
      await expect(dataSource.query(`UPDATE audit_events SET reason = 'tampered'`)).rejects.toThrow(
        /append-only/i,
      );
    });

    it('refuses a DELETE', async () => {
      await expect(dataSource.query(`DELETE FROM audit_events`)).rejects.toThrow(/append-only/i);
    });

    it('still allows an INSERT, which is the only thing it should allow', async () => {
      await expect(
        audit.record({
          action: AuditAction.LedgerPosted,
          targetType: 'ledger',
          targetId: 'posting-2',
        }),
      ).resolves.not.toThrow();

      expect(await dataSource.getRepository(AuditEventEntity).count()).toBe(2);
    });
  });

  it('stores metadata as references rather than contents', async () => {
    await audit.record({
      action: AuditAction.LocationAccessed,
      targetType: 'tracking_session',
      targetId: 'session-1',
      metadata: { sessionId: 'session-1', viewerId: 'user-4' },
    });

    const row = await dataSource
      .getRepository(AuditEventEntity)
      .findOneByOrFail({ targetId: 'session-1' });

    // No coordinate ever reaches the audit trail. TRK-040 records that access
    // happened, not what was seen.
    const serialised = JSON.stringify(row.metadata);
    expect(serialised).not.toMatch(/latitude|longitude|coordinates/i);
  });
});
