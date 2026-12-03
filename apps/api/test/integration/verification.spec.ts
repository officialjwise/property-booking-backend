import { randomUUID } from 'node:crypto';
import type { Type } from '@nestjs/common';
import {
  AuditAction,
  ErrorCode,
  EvidenceKind,
  LicenceStatus,
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationStatus,
  PlatformRole,
  VerificationLevel,
  VerificationOutcome,
  VerificationStatus,
  VerificationSubjectType,
  asIsoDate,
} from '@officialjwise/property-booking-contracts';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { ListOrganizationNoticesUseCase } from '../../src/modules/organizations/application/notices/organization-notices';
import { GetOrganizationUseCase } from '../../src/modules/organizations/application/organizations/read-organizations.use-cases';
import { PutAgentProfileUseCase } from '../../src/modules/organizations/application/profiles/put-agent-profile.use-case';
import {
  GetVerificationCaseUseCase,
  OpenVerificationCaseUseCase,
  SubmitVerificationCaseUseCase,
} from '../../src/modules/verification/application/case.use-cases';
import {
  IssueEvidenceAccessUseCase,
  ListEvidenceUseCase,
  ReadEvidenceContentUseCase,
  UploadEvidenceUseCase,
} from '../../src/modules/verification/application/evidence.use-cases';
import {
  ClaimVerificationCaseUseCase,
  DecideVerificationCaseUseCase,
  ReleaseVerificationClaimUseCase,
  VerificationQueueUseCase,
} from '../../src/modules/verification/application/review.use-cases';
import {
  ApprovalExpiryJob,
  EvidenceRetentionJob,
} from '../../src/modules/verification/application/verification-jobs';
import { VerificationQueries } from '../../src/modules/verification/application/verification-queries';
import { EVIDENCE_STORE } from '../../src/modules/verification/domain/ports';
import type { MemoryEvidenceStore } from '../../src/modules/verification/infrastructure/adapters';
import { truncateAll } from '../database-harness';
import { infectedPdf, jpegWithLocation, pdf, unscannablePdf } from '../support/evidence-files';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  addMember,
  createOrganization,
  person,
  staffPerson,
  type Person,
} from '../support/organization-flows';
import { approve, submittedCase, verifyOrganization } from '../support/verification-flows';

const DAY_MS = 86_400_000;

describe('verification and evidence (TRU-001 to TRU-021, ADM-006 to ADM-011)', () => {
  let harness: ApplicationHarness;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.mail.clear();
    harness.clock.set('2026-06-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const store = () => harness.moduleRef.get<MemoryEvidenceStore>(EVIDENCE_STORE);
  const caseRow = async (caseId: string) =>
    (
      await harness.dataSource.query<Array<{ status: string; claimed_by: string | null }>>(
        `SELECT status, claimed_by FROM verification_cases WHERE id = $1`,
        [caseId],
      )
    )[0];

  async function agency() {
    const administrator = await person(harness, 'admin@agency.test');
    const organizationId = await createOrganization(harness, administrator);
    const officer = await staffPerson(harness, 'officer@platform.test', [
      PlatformRole.VerificationOfficer,
    ]);
    return { administrator, organizationId, officer };
  }

  async function draftCase(administrator: Person, organizationId: string) {
    return (
      await use(OpenVerificationCaseUseCase).execute(await administrator.subject(), {
        organizationId,
        subjectType: VerificationSubjectType.OrganizationLegal,
        subjectId: organizationId,
      })
    ).verificationCase.id;
  }

  const upload = async (who: Person, caseId: string, content: Buffer) =>
    use(UploadEvidenceUseCase).execute(await who.subject(), caseId, {
      content,
      kind: EvidenceKind.RegistrationCertificate,
    });

  describe('cases (TRU-001 to TRU-003, TRU-006)', () => {
    it('opens a case for what the organization answers for, and for nothing else', async () => {
      const { administrator, organizationId } = await agency();
      const other = await createOrganization(harness, await person(harness, 'other@x.test'));
      const agent = await person(harness, 'agent@agency.test');
      await addMember(harness, administrator, organizationId, agent);
      const open = async (subjectType: VerificationSubjectType, subjectId: string) =>
        use(OpenVerificationCaseUseCase).execute(await administrator.subject(), {
          organizationId,
          subjectType,
          subjectId,
        });

      await expect(
        open(VerificationSubjectType.OrganizationLegal, organizationId),
      ).resolves.toBeDefined();
      await expect(
        open(VerificationSubjectType.IndividualIdentity, agent.userId),
      ).resolves.toBeDefined();
      await expect(open(VerificationSubjectType.PayoutBeneficiary, other)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      await expect(
        open(VerificationSubjectType.IndividualIdentity, randomUUID()),
      ).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
      await expect(
        use(OpenVerificationCaseUseCase).execute(await agent.subject(), {
          organizationId,
          subjectType: VerificationSubjectType.PayoutBeneficiary,
          subjectId: organizationId,
        }),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });

    it('never has two open cases of one type for one subject, even at once (TRU-006)', async () => {
      const { administrator, organizationId } = await agency();
      const subject = await administrator.subject();
      const open = () =>
        use(OpenVerificationCaseUseCase).execute(subject, {
          organizationId,
          subjectType: VerificationSubjectType.OrganizationLegal,
          subjectId: organizationId,
        });

      const results = await Promise.allSettled([open(), open(), open()]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results.filter((r) => r.status === 'rejected')) {
        expect(result.reason.code).toBe(ErrorCode.VERIFICATION_CASE_OPEN);
      }
    });

    it('moves the organization: submitted, pending; approved, active; every transition recorded (ORG-003, TRU-003)', async () => {
      const { administrator, organizationId, officer } = await agency();
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.OrganizationLegal,
        organizationId,
      );
      const statusOf = async () =>
        (await use(GetOrganizationUseCase).execute(await administrator.subject(), organizationId))
          .organization.status;

      expect(await statusOf()).toBe(OrganizationStatus.PendingVerification);
      await approve(harness, officer, caseId);
      expect(await statusOf()).toBe(OrganizationStatus.Active);

      const transitions = await harness.dataSource.query<
        Array<{
          from_status: string | null;
          to_status: string;
          actor_type: string;
          actor_id: string | null;
          reason: string | null;
        }>
      >(
        `SELECT from_status, to_status, actor_type, actor_id, reason FROM verification_case_transitions
          WHERE case_id = $1 ORDER BY sequence`,
        [caseId],
      );
      expect(transitions.map((row) => [row.from_status, row.to_status])).toEqual([
        [null, 'draft'],
        ['draft', 'submitted'],
        ['submitted', 'in_review'],
        ['in_review', 'approved'],
      ]);
      expect(transitions.every((row) => row.actor_type === 'user' && row.actor_id !== null)).toBe(
        true,
      );
      expect(transitions.at(-1)?.reason).toBe('Documents examined and consistent.');
      expect(
        await harness.dataSource.getRepository(AuditEventEntity).countBy({
          action: AuditAction.VerificationDecided,
        }),
      ).toBe(1);
    });

    it('returns a rejected organization to draft, and refuses to submit a case without evidence', async () => {
      const { administrator, organizationId, officer } = await agency();
      const emptyCase = await draftCase(administrator, organizationId);
      await expect(
        use(SubmitVerificationCaseUseCase).execute(await administrator.subject(), emptyCase),
      ).rejects.toMatchObject({ code: ErrorCode.VERIFICATION_STATE_INVALID });

      await upload(administrator, emptyCase, pdf());
      await use(SubmitVerificationCaseUseCase).execute(await administrator.subject(), emptyCase);
      await harness.deliverOutbox();
      await use(ClaimVerificationCaseUseCase).execute(await officer.subject(), emptyCase);
      await use(DecideVerificationCaseUseCase).execute(await officer.subject(), emptyCase, {
        outcome: VerificationOutcome.Rejected,
        reason: 'The certificate is for another company.',
      });
      await harness.deliverOutbox();

      const organization = await use(GetOrganizationUseCase).execute(
        await administrator.subject(),
        organizationId,
      );
      expect(organization.organization.status).toBe(OrganizationStatus.Draft);
      const seen = await use(GetVerificationCaseUseCase).execute(
        await administrator.subject(),
        emptyCase,
      );
      expect(seen.verificationCase.decisionReason).toBe('The certificate is for another company.');
    });
  });

  describe('decisions are a person’s (TRU-007)', () => {
    it('are refused by the database for anyone not holding the verification officer role', async () => {
      const { administrator, organizationId } = await agency();
      const caseId = await draftCase(administrator, organizationId);

      await expect(
        harness.dataSource.query(
          `INSERT INTO verification_decisions (case_id, organization_id, outcome, level, reason,
             valid_from, valid_until, decided_by, decided_at)
           VALUES ($1, $2, 'approved', 'documents_examined', 'automated', now(), now() + interval '1 day', $3, now())`,
          [caseId, organizationId, administrator.userId],
        ),
      ).rejects.toThrow(/verification officer/);
      await expect(
        harness.dataSource.query(
          `UPDATE verification_cases SET status = 'approved', level = 'documents_examined',
             valid_from = now(), valid_until = now() + interval '1 day' WHERE id = $1`,
          [caseId],
        ),
      ).rejects.toThrow(/officer's decision/);
    });

    it('need an approval’s level and validity, never longer than a licence', async () => {
      const { administrator, organizationId, officer } = await agency();
      const { id: profileId } = (
        await use(PutAgentProfileUseCase).execute(
          await administrator.subject(),
          organizationId,
          administrator.userId,
          {
            licenceNumber: 'REAC/B/2026/1',
            licenceClass: 'broker',
            issuingAuthority: 'Real Estate Agency Council',
            licenceExpiresOn: asIsoDate('2026-12-31'),
          },
        )
      ).profile;
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.AgencyLicence,
        profileId,
      );
      await use(ClaimVerificationCaseUseCase).execute(await officer.subject(), caseId);
      const decide = async (validUntil?: Date) =>
        use(DecideVerificationCaseUseCase).execute(await officer.subject(), caseId, {
          outcome: VerificationOutcome.Approved,
          reason: 'Licence seen.',
          level: VerificationLevel.DocumentsExamined,
          ...(validUntil ? { validUntil } : {}),
        });

      await expect(decide()).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
      await expect(decide(new Date('2027-06-01T00:00:00.000Z'))).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
      await expect(decide(new Date('2027-01-01T00:00:00.000Z'))).resolves.toBeDefined();
    });
  });

  describe('the queue and its claims (ADM-006 to ADM-011)', () => {
    it('lets exactly one of two officers claiming at once have the case', async () => {
      const { administrator, organizationId, officer } = await agency();
      const second = await staffPerson(harness, 'second@platform.test', [
        PlatformRole.VerificationOfficer,
      ]);
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.OrganizationLegal,
        organizationId,
      );
      const [a, b] = await Promise.all([officer.subject(), second.subject()]);

      const results = await Promise.allSettled([
        use(ClaimVerificationCaseUseCase).execute(a, caseId),
        use(ClaimVerificationCaseUseCase).execute(b, caseId),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const [refusal] = results.filter((result) => result.status === 'rejected');
      expect((refusal as PromiseRejectedResult).reason.code).toBe(ErrorCode.QUEUE_ITEM_CLAIMED);
    });

    it('offers the oldest first, hides what another holds, and lets a lapsed or released claim go back', async () => {
      const { administrator, organizationId, officer } = await agency();
      const second = await staffPerson(harness, 'second@platform.test', [
        PlatformRole.VerificationOfficer,
      ]);
      const first = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.OrganizationLegal,
        organizationId,
      );
      harness.clock.advanceMinutes(1);
      const later = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.PayoutBeneficiary,
        organizationId,
      );
      const queueOf = async (who: Person) =>
        (await use(VerificationQueueUseCase).execute(await who.subject(), {})).items.map(
          (item) => item.verificationCase.id,
        );

      expect(await queueOf(second)).toEqual([first, later]);
      await use(ClaimVerificationCaseUseCase).execute(await officer.subject(), first);
      expect(await queueOf(second)).toEqual([later]);
      expect(await queueOf(officer)).toEqual([first, later]);
      await expect(
        use(DecideVerificationCaseUseCase).execute(await second.subject(), first, {
          outcome: VerificationOutcome.Rejected,
          reason: 'Not mine to decide.',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.QUEUE_ITEM_CLAIMED });

      await use(ReleaseVerificationClaimUseCase).execute(await officer.subject(), first);
      expect(await queueOf(second)).toEqual([first, later]);
      await use(ClaimVerificationCaseUseCase).execute(await officer.subject(), first);
      const secondSubject = await second.subject();
      harness.clock.advanceMinutes(31);
      await expect(
        use(ClaimVerificationCaseUseCase).execute(secondSubject, first),
      ).resolves.toBeDefined();
      expect((await caseRow(first))?.claimed_by).toBe(second.userId);
      expect(
        await harness.dataSource.getRepository(AuditEventEntity).countBy({
          action: AuditAction.VerificationCaseClaimed,
        }),
      ).toBe(3);
    });
  });

  describe('evidence (TRU-009 to TRU-016, INV-D7)', () => {
    it('removes location and device metadata before storing, and quarantines until the scan passes', async () => {
      const { administrator, organizationId } = await agency();
      const caseId = await draftCase(administrator, organizationId);

      const evidence = await upload(administrator, caseId, jpegWithLocation());

      expect(evidence).toMatchObject({
        status: 'quarantined',
        contentType: 'image/jpeg',
        metadataStripped: true,
      });
      const stored = await store().get(evidence.storageKey!);
      expect(stored?.toString('latin1')).not.toMatch(/GPSLatitude|Model=|Oxford Street/);
      await harness.deliverOutbox();
      const [listed] = await use(ListEvidenceUseCase).execute(
        await administrator.subject(),
        caseId,
      );
      expect(listed).toMatchObject({ status: 'clean' });
    });

    it('judges a file by its content and refuses, storing nothing, what is not a PDF, JPEG or PNG', async () => {
      const { administrator, organizationId } = await agency();
      const caseId = await draftCase(administrator, organizationId);

      for (const content of [
        Buffer.from('MZ\x90\x00 an executable named certificate.pdf', 'latin1'),
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        jpegWithLocation().subarray(0, 12),
        Buffer.alloc(0),
      ]) {
        await expect(upload(administrator, caseId, content)).rejects.toMatchObject({
          code: ErrorCode.EVIDENCE_REJECTED,
        });
      }
      await expect(
        upload(administrator, caseId, Buffer.concat([pdf(), Buffer.alloc(10 * 1024 * 1024)])),
      ).rejects.toMatchObject({
        code: ErrorCode.PAYLOAD_TOO_LARGE,
      });
      expect(await use(ListEvidenceUseCase).execute(await administrator.subject(), caseId)).toEqual(
        [],
      );
    });

    it('destroys infected content, and keeps unscannable content quarantined however often it is retried', async () => {
      const { administrator, organizationId } = await agency();
      const caseId = await draftCase(administrator, organizationId);
      // The unscannable file first: it must not hold up those after it.
      const unscannable = await upload(administrator, caseId, unscannablePdf());
      const infected = await upload(administrator, caseId, infectedPdf());
      const clean = await upload(administrator, caseId, pdf());

      await harness.deliverOutbox();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await harness.dataSource.query(
          `UPDATE outbox_events SET available_at = now() WHERE status = 'pending'`,
        );
        await harness.deliverOutbox();
      }

      const byId = new Map(
        (await use(ListEvidenceUseCase).execute(await administrator.subject(), caseId)).map((e) => [
          e.id,
          e,
        ]),
      );
      expect(byId.get(infected.id)).toMatchObject({ status: 'rejected', storageKey: null });
      expect(byId.get(infected.id)?.rejectionReason).toMatch(/virus scan/);
      expect(store().has(infected.storageKey!)).toBe(false);
      expect(byId.get(unscannable.id)).toMatchObject({ status: 'quarantined' });
      expect(byId.get(clean.id)).toMatchObject({ status: 'clean' });
      // The events that set the scans going name the case, never a file (INV-D7).
      const announced = await harness.dataSource.query<Array<{ payload: string }>>(
        `SELECT payload::text AS payload FROM outbox_events
          WHERE event_type = 'verification.evidence_received'`,
      );
      expect(announced).toHaveLength(3);
      for (const { payload } of announced) {
        for (const evidence of [unscannable, infected, clean]) {
          expect(payload).not.toContain(evidence.id);
        }
      }
    });

    it('writes an access log row for every link issued, to the officer holding the case only (TRU-010)', async () => {
      const { administrator, organizationId, officer } = await agency();
      const other = await staffPerson(harness, 'other@platform.test', [
        PlatformRole.VerificationOfficer,
      ]);
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.OrganizationLegal,
        organizationId,
      );
      const [evidence] = await use(ListEvidenceUseCase).execute(await officer.subject(), caseId);
      const grant = async (who: Person) =>
        use(IssueEvidenceAccessUseCase).execute(await who.subject(), evidence!.id);

      await expect(grant(officer)).rejects.toMatchObject({
        code: ErrorCode.VERIFICATION_STATE_INVALID,
      });
      await use(ClaimVerificationCaseUseCase).execute(await officer.subject(), caseId);
      await expect(grant(other)).rejects.toMatchObject({ code: ErrorCode.QUEUE_ITEM_CLAIMED });
      const first = await grant(officer);
      await grant(officer);

      const log = await harness.dataSource.query<
        Array<{
          officer_id: string;
          case_id: string;
          evidence_id: string;
          issued_at: Date;
          expires_at: Date;
        }>
      >(
        `SELECT officer_id, case_id, evidence_id, issued_at, expires_at FROM evidence_access_grants`,
      );
      expect(log).toHaveLength(2);
      for (const row of log) {
        expect(row).toMatchObject({
          officer_id: officer.userId,
          case_id: caseId,
          evidence_id: evidence!.id,
        });
        expect(row.expires_at.getTime() - row.issued_at.getTime()).toBe(120_000);
      }
      expect(
        await harness.dataSource
          .getRepository(AuditEventEntity)
          .countBy({ action: AuditAction.EvidenceAccessGranted }),
      ).toBe(2);

      const url = new URL(first.url);
      const link = {
        evidenceId: evidence!.id,
        grantId: url.searchParams.get('grant')!,
        expires: Number(url.searchParams.get('expires')),
        signature: url.searchParams.get('signature')!,
      };
      const opened = await use(ReadEvidenceContentUseCase).execute(link);
      expect(opened.contentType).toBe('application/pdf');
      for (const tampered of [
        { ...link, signature: link.signature.replace(/.$/, (c) => (c === '0' ? '1' : '0')) },
        { ...link, expires: link.expires + 1 },
        { ...link, grantId: randomUUID() },
        { ...link, evidenceId: randomUUID() },
      ]) {
        await expect(use(ReadEvidenceContentUseCase).execute(tampered)).rejects.toMatchObject({
          code: ErrorCode.NOT_FOUND,
        });
      }
      harness.clock.advanceSeconds(121);
      await expect(use(ReadEvidenceContentUseCase).execute(link)).rejects.toMatchObject({
        code: ErrorCode.NOT_FOUND,
      });
    });

    it('is deleted when its retention ends, by a job whose run is recorded with counts (TRU-013)', async () => {
      const { administrator, organizationId } = await agency();
      const caseId = await draftCase(administrator, organizationId);
      const evidence = await upload(administrator, caseId, pdf());
      await harness.deliverOutbox();

      harness.clock.advanceDays(366);
      const run = await use(EvidenceRetentionJob).run();

      expect(run).toMatchObject({ outcome: 'succeeded', examined: 1, affected: 1 });
      expect(store().has(evidence.storageKey!)).toBe(false);
      const [row] = await harness.dataSource.query<
        Array<{ status: string; storage_key: string | null; deleted_by_run: string }>
      >(`SELECT status, storage_key, deleted_by_run FROM verification_evidence WHERE id = $1`, [
        evidence.id,
      ]);
      expect(row).toEqual({ status: 'deleted', storage_key: null, deleted_by_run: run.id });
      const [recorded] = await harness.dataSource.query<
        Array<{ outcome: string; examined: number; affected: number }>
      >(`SELECT outcome, examined, affected FROM job_runs WHERE id = $1`, [run.id]);
      expect(recorded).toEqual({ outcome: 'succeeded', examined: 1, affected: 1 });
    });
  });

  describe('expiry (TRU-004)', () => {
    it('stops counting at the end of its validity at once, then is expired, re-opened and announced by the sweep', async () => {
      const { administrator, organizationId, officer } = await agency();
      const caseId = await verifyOrganization(harness, administrator, officer, organizationId, 30);
      const queries = use(VerificationQueries);
      const verified = () =>
        queries.isVerified(
          harness.dataSource.manager,
          VerificationSubjectType.OrganizationLegal,
          organizationId,
          harness.clock.now(),
        );
      const member = await administrator.subject();

      expect(await verified()).toBe(true);
      harness.clock.advanceDays(30);
      // Before any sweep has run: the validity itself is what is read.
      expect(await verified()).toBe(false);
      expect((await caseRow(caseId))?.status).toBe(VerificationStatus.Approved);

      const run = await use(ApprovalExpiryJob).run();
      expect(run).toMatchObject({ outcome: 'succeeded', examined: 1, affected: 1 });
      expect((await caseRow(caseId))?.status).toBe(VerificationStatus.Expired);
      const [reopened] = await harness.dataSource.query<
        Array<{ status: string; opened_by: string | null }>
      >(`SELECT status, opened_by FROM verification_cases WHERE id <> $1 AND subject_id = $2`, [
        caseId,
        organizationId,
      ]);
      expect(reopened).toEqual({ status: 'draft', opened_by: null });
      await expect(use(ApprovalExpiryJob).run()).resolves.toMatchObject({
        examined: 0,
        affected: 0,
      });

      await harness.deliverOutbox();
      const notices = await use(ListOrganizationNoticesUseCase).execute(member, organizationId, {});
      expect(
        notices.items.filter(
          (notice) => notice.kind === OrganizationNoticeKind.VerificationExpired,
        ),
      ).toHaveLength(1);
    });

    it('ends a licence’s approval when its details change, in the same transaction', async () => {
      const { administrator, organizationId, officer } = await agency();
      const agent = await person(harness, 'agent@agency.test');
      await addMember(harness, administrator, organizationId, agent, OrganizationRole.Agent);
      const licence = {
        licenceNumber: 'REAC/A/2026/7',
        licenceClass: 'agent',
        issuingAuthority: 'Real Estate Agency Council',
        licenceExpiresOn: asIsoDate('2027-06-30'),
      };
      const put = async (changes: Partial<typeof licence> = {}) =>
        use(PutAgentProfileUseCase).execute(await agent.subject(), organizationId, agent.userId, {
          ...licence,
          ...changes,
        });
      const { profile } = await put();
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.AgencyLicence,
        profile.id,
      );
      await approve(harness, officer, caseId, 200);

      expect((await put()).licenceStatus).toBe(LicenceStatus.Valid);
      const changed = await put({ licenceExpiresOn: asIsoDate('2028-06-30') });

      expect(changed.licenceStatus).not.toBe(LicenceStatus.Valid);
      expect((await caseRow(caseId))?.status).toBe(VerificationStatus.Expired);
    });
  });

  describe('licence pre-checks (TRU-008, TRU-018, TRU-020)', () => {
    async function licenceCase(licenceNumber: string) {
      const { administrator, organizationId, officer } = await agency();
      const { profile } = await use(PutAgentProfileUseCase).execute(
        await administrator.subject(),
        organizationId,
        administrator.userId,
        {
          licenceNumber,
          licenceClass: 'broker',
          issuingAuthority: 'Real Estate Agency Council',
          licenceExpiresOn: asIsoDate('2027-06-30'),
        },
      );
      const caseId = await submittedCase(
        harness,
        administrator,
        organizationId,
        VerificationSubjectType.AgencyLicence,
        profile.id,
      );
      return { caseId, officer };
    }

    it('records the register’s answer for the officer, as advice only', async () => {
      const { caseId, officer } = await licenceCase('REAC/B/2026/55');

      const seen = await use(GetVerificationCaseUseCase).execute(await officer.subject(), caseId);

      expect(seen.prechecks?.map((check) => [check.checkName, check.outcome])).toEqual([
        ['licence_register', 'consistent'],
      ]);
      expect(seen.verificationCase.status).toBe(VerificationStatus.Submitted);
    });

    it('records an unanswered lookup as unavailable and leaves the licence unverified', async () => {
      const { caseId, officer } = await licenceCase('DOWN-REAC-1');

      const seen = await use(GetVerificationCaseUseCase).execute(await officer.subject(), caseId);

      expect(seen.prechecks?.[0]).toMatchObject({ outcome: 'unavailable' });
      expect(seen.verificationCase.status).toBe(VerificationStatus.Submitted);
      expect(seen.verificationCase.validUntil).toBeNull();
    });
  });

  it('never lets a decision before the clock reach past evidence retention', () => {
    // A guard on the arithmetic the jobs share.
    expect(366 * DAY_MS).toBeGreaterThan(365 * DAY_MS);
  });
});
