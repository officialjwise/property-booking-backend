import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  SettingChangeState,
  SettingKind,
  type CursorPage,
  type CursorPageQuery,
  type SettingChangesQuery,
  type SettingValue,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound, validationFailed } from '@/common/errors/app-error';
import {
  decodeCursor,
  invalidCursor,
  keysetPage,
  pageLimit,
  toCursorPage,
} from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { SettingChangeEntity } from '../infrastructure/setting-change.entity';
import {
  needsSecondPerson,
  SETTINGS,
  settingDefinition,
  type SettingDefinition,
} from './catalogue';
import { PlatformSettings, type AppliedSetting } from './platform-settings';

const PLATFORM_SETTING = { type: 'platform_setting' } as const;
const EPOCH = new Date(0);

/** A setting as it stands: its definition, the environment's value, and what is in force. */
export interface SettingRecord {
  readonly definition: SettingDefinition;
  readonly environmentValue: SettingValue;
  readonly current: AppliedSetting | null;
  readonly pending: SettingChangeEntity | null;
}

/** Exactly one of a value, the environment's, or an earlier applied change's (ADM-029). */
export interface SettingChangeInput {
  readonly value?: SettingValue;
  readonly followEnvironment?: boolean;
  readonly restoresChangeId?: string;
  readonly reason: string;
}

export function environmentValue(definition: SettingDefinition, config: AppConfig): SettingValue {
  return definition.kind === SettingKind.Number
    ? definition.environment(config)
    : config.features[definition.feature];
}

/** A fixed list, a page at a time, continuing after the key the cursor names. */
export function listPage<T, V>(
  items: readonly T[],
  keyOf: (item: T) => string,
  query: CursorPageQuery,
  present: (item: T) => V,
): CursorPage<V> {
  const limit = pageLimit(query);
  let start = 0;
  if (query.cursor !== undefined) {
    const after = decodeCursor(query.cursor).id;
    const index = items.findIndex((item) => keyOf(item) === after);
    if (index < 0) {
      throw invalidCursor();
    }
    start = index + 1;
  }
  return toCursorPage(
    items.slice(start, start + limit + 1),
    limit,
    (item) => ({ at: EPOCH, id: keyOf(item) }),
    present,
  );
}

function definitionOrNotFound(key: string): SettingDefinition {
  const definition = settingDefinition(key);
  if (!definition) {
    throw notFound('Setting');
  }
  return definition;
}

/** One change to a setting at a time, and its versions in order. */
async function lockSetting(manager: EntityManager, key: string): Promise<void> {
  await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
    `pmtp.setting:${key}`,
  ]);
}

async function nextVersion(manager: EntityManager, key: string): Promise<number> {
  const [row] = await manager.query<{ next: number }[]>(
    `SELECT coalesce(max(version), 0) + 1 AS next
       FROM setting_changes
      WHERE setting_key = $1 AND state = 'applied'`,
    [key],
  );
  return Number(row?.next ?? 1);
}

function settingChangePending(): AppError {
  return new AppError(
    ErrorCode.SETTING_CHANGE_PENDING,
    'This setting already has a change waiting for a second administrator. Approve or refuse it first.',
  );
}

function isOnePendingViolation(error: unknown): boolean {
  const driverError = (error as { driverError?: { code?: string; constraint?: string } })
    .driverError;
  return driverError?.code === '23505' && driverError.constraint === 'setting_changes_one_pending';
}

/** Throws `VALIDATION_FAILED` unless the value is one the setting takes. */
function ensureValueValid(definition: SettingDefinition, value: SettingValue): void {
  const refuse = (rule: string, message: string) =>
    validationFailed([{ field: 'value', rule, message }]);
  if (definition.kind === SettingKind.FeatureSwitch) {
    if (value !== false) {
      throw refuse(
        'switchTurnsOffOnly',
        'A switch only turns its feature off, with `false`. Send `followEnvironment: true` to turn it back to what the environment says; only the environment turns a feature on.',
      );
    }
    return;
  }
  if (value === null) {
    if (!definition.nullable) {
      throw refuse('required', `${definition.key} always has a value.`);
    }
    return;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw refuse('wholeNumber', `${definition.key} is a whole number of ${definition.unit}.`);
  }
  if (value < definition.minimum || value > definition.maximum) {
    throw refuse(
      'range',
      `${definition.key} is between ${definition.minimum} and ${definition.maximum} ${definition.unit}.`,
    );
  }
}

/** `GET /admin/settings`. ADM-028. Every setting, as it stands. Administrators. */
@Injectable()
export class ListSettingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<SettingRecord>> {
    this.authorization.ensure(subject, Action.SettingRead, PLATFORM_SETTING);
    const page = listPage(
      SETTINGS,
      (definition) => definition.key,
      query,
      (definition) => definition,
    );
    const applied = await this.settings.everyApplied();
    const pending = await this.dataSource
      .getRepository(SettingChangeEntity)
      .findBy({ state: SettingChangeState.Pending });
    const pendingByKey = new Map(pending.map((change) => [change.settingKey, change]));
    return {
      items: page.items.map((definition) => ({
        definition,
        environmentValue: environmentValue(definition, this.config),
        current: applied.get(definition.key) ?? null,
        pending: pendingByKey.get(definition.key) ?? null,
      })),
      pageInfo: page.pageInfo,
    };
  }
}

/** `GET /admin/settings/{key}`. ADM-028. One setting, as it stands. Administrators. */
@Injectable()
export class GetSettingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(subject: UserSubject, key: string): Promise<SettingRecord> {
    this.authorization.ensure(subject, Action.SettingRead, PLATFORM_SETTING);
    const definition = definitionOrNotFound(key);
    return {
      definition,
      environmentValue: environmentValue(definition, this.config),
      current: await this.settings.applied(definition.key),
      pending: await this.dataSource
        .getRepository(SettingChangeEntity)
        .findOneBy({ settingKey: definition.key, state: SettingChangeState.Pending }),
    };
  }
}

/**
 * `GET /admin/setting-changes` and `GET /admin/settings/{key}/changes`.
 * ADM-029. Every change, newest first: applied, waiting or refused.
 * Administrators.
 */
@Injectable()
export class ListSettingChangesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: SettingChangesQuery,
  ): Promise<CursorPage<SettingChangeEntity>> {
    this.authorization.ensure(subject, Action.SettingRead, PLATFORM_SETTING);
    const builder = this.dataSource.getRepository(SettingChangeEntity).createQueryBuilder('c');
    if (query.key !== undefined) {
      builder.andWhere('c.settingKey = :key', { key: definitionOrNotFound(query.key).key });
    }
    if (query.state !== undefined) {
      builder.andWhere('c.state = :state', { state: query.state });
    }
    const rows = await keysetPage(builder, 'c', 'requestedAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.requestedAt, id: row.id }),
      (row) => row,
    );
  }
}

/**
 * `POST /admin/settings/{key}/changes`. ADM-028, ADM-029, ADM-032.
 *
 * An administrator, with a fresh step-up, changes a setting: to a value, back
 * to the environment's, or back to an earlier applied change's. Each is a new
 * version, audited with who and why. A change to a setting about money,
 * retention or legal compliance waits for a second administrator, and the
 * setting waits for one decision at a time.
 */
@Injectable()
export class RequestSettingChangeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  execute(
    subject: UserSubject,
    key: string,
    input: SettingChangeInput,
  ): Promise<SettingChangeEntity> {
    this.authorization.ensure(subject, Action.SettingChange, PLATFORM_SETTING);
    const definition = definitionOrNotFound(key);
    const given = [
      input.value !== undefined,
      input.followEnvironment === true,
      input.restoresChangeId !== undefined,
    ].filter(Boolean).length;
    if (given !== 1 || input.followEnvironment === false) {
      throw validationFailed([
        {
          field: 'value',
          rule: 'exactlyOne',
          message: 'Send exactly one of value, followEnvironment: true, or restoresChangeId.',
        },
      ]);
    }
    if (input.value !== undefined) {
      ensureValueValid(definition, input.value);
    }
    return this.dataSource
      .transaction(async (manager) => {
        await lockSetting(manager, definition.key);
        const changes = manager.getRepository(SettingChangeEntity);
        if (
          await changes.existsBy({ settingKey: definition.key, state: SettingChangeState.Pending })
        ) {
          throw settingChangePending();
        }
        const target = await this.target(manager, definition, input);
        const secondPerson = needsSecondPerson(definition);
        const now = this.clock.now();
        const id = randomUUID();
        const version = secondPerson ? null : await nextVersion(manager, definition.key);
        await manager.query(
          `INSERT INTO setting_changes
             (id, setting_key, value, follows_environment, restores_change_id, reason,
              requested_by, requested_at, second_person_required, state,
              decided_by, decided_at, decision_reason, version)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL, $13)`,
          [
            id,
            definition.key,
            target.followsEnvironment ? null : JSON.stringify(target.value),
            target.followsEnvironment,
            input.restoresChangeId ?? null,
            input.reason,
            subject.userId,
            now,
            secondPerson,
            secondPerson ? SettingChangeState.Pending : SettingChangeState.Applied,
            secondPerson ? null : subject.userId,
            secondPerson ? null : now,
            version,
          ],
        );
        const change = await changes.findOneByOrFail({ id });
        await this.audit.record(
          {
            action: secondPerson ? AuditAction.SettingChangeRequested : AuditAction.SettingChanged,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'setting',
            targetId: change.id,
            reason: change.reason,
            metadata: auditDetails(change),
          },
          manager,
        );
        return change;
      })
      .catch((error: unknown) => {
        throw isOnePendingViolation(error) ? settingChangePending() : error;
      });
  }

  /** The value asked for, or the one an earlier applied change of this setting held. */
  private async target(
    manager: EntityManager,
    definition: SettingDefinition,
    input: SettingChangeInput,
  ): Promise<{ value: SettingValue; followsEnvironment: boolean }> {
    if (input.restoresChangeId === undefined) {
      return input.followEnvironment === true
        ? { value: null, followsEnvironment: true }
        : { value: input.value ?? null, followsEnvironment: false };
    }
    const earlier = await manager
      .getRepository(SettingChangeEntity)
      .findOneBy({ id: input.restoresChangeId, settingKey: definition.key });
    if (!earlier) {
      throw notFound('Setting change');
    }
    if (earlier.state !== SettingChangeState.Applied) {
      throw conflict('Only a change that was applied can be restored.');
    }
    return { value: earlier.value, followsEnvironment: earlier.followsEnvironment };
  }
}

/**
 * `POST /admin/setting-changes/{changeId}/approvals`. ADM-032.
 *
 * A second administrator, with a fresh step-up, applies a change someone
 * else asked for. It becomes the setting's next version from this moment.
 */
@Injectable()
export class ApproveSettingChangeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  execute(subject: UserSubject, changeId: string, reason: string): Promise<SettingChangeEntity> {
    const authorize = (change: SettingChangeEntity) =>
      this.authorization.ensure(subject, Action.SettingChangeApprove, {
        type: 'setting_change',
        requestedBy: change.requestedBy,
      });
    return decide(this.dataSource, changeId, authorize, async (manager, change) => {
      const now = this.clock.now();
      const version = await nextVersion(manager, change.settingKey);
      await manager.query(
        `UPDATE setting_changes
            SET state = 'applied', decided_by = $2, decided_at = $3, decision_reason = $4,
                version = $5
          WHERE id = $1`,
        [change.id, subject.userId, now, reason, version],
      );
      const applied = await manager
        .getRepository(SettingChangeEntity)
        .findOneByOrFail({ id: change.id });
      await this.audit.record(
        {
          action: AuditAction.SettingChanged,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'setting',
          targetId: applied.id,
          reason,
          metadata: auditDetails(applied),
        },
        manager,
      );
      return applied;
    });
  }
}

/**
 * `POST /admin/setting-changes/{changeId}/refusals`. ADM-032. Any
 * administrator refuses a waiting change, the one who asked included, which
 * is withdrawing it. It never took effect, and stays in the record.
 */
@Injectable()
export class RefuseSettingChangeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  execute(subject: UserSubject, changeId: string, reason: string): Promise<SettingChangeEntity> {
    const authorize = (change: SettingChangeEntity) =>
      this.authorization.ensure(subject, Action.SettingChangeRefuse, {
        type: 'setting_change',
        requestedBy: change.requestedBy,
      });
    return decide(this.dataSource, changeId, authorize, async (manager, change) => {
      await manager.query(
        `UPDATE setting_changes
            SET state = 'refused', decided_by = $2, decided_at = $3, decision_reason = $4
          WHERE id = $1`,
        [change.id, subject.userId, this.clock.now(), reason],
      );
      const refused = await manager
        .getRepository(SettingChangeEntity)
        .findOneByOrFail({ id: change.id });
      await this.audit.record(
        {
          action: AuditAction.SettingChangeRefused,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'setting',
          targetId: refused.id,
          reason,
          metadata: auditDetails(refused),
        },
        manager,
      );
      return refused;
    });
  }
}

/**
 * Decides a waiting change under its setting's lock, then its own row's: the
 * order a request takes them in, so the two never wait on each other.
 */
async function decide(
  dataSource: DataSource,
  changeId: string,
  authorize: (change: SettingChangeEntity) => void,
  work: (manager: EntityManager, change: SettingChangeEntity) => Promise<SettingChangeEntity>,
): Promise<SettingChangeEntity> {
  return dataSource.transaction(async (manager) => {
    const changes = manager.getRepository(SettingChangeEntity);
    const found = await changes.findOneBy({ id: changeId });
    if (!found) {
      throw notFound('Setting change');
    }
    await lockSetting(manager, found.settingKey);
    const change = await changes.findOneOrFail({
      where: { id: changeId },
      lock: { mode: 'pessimistic_write' },
    });
    authorize(change);
    if (change.state !== SettingChangeState.Pending) {
      throw conflict('This change has already been decided.');
    }
    return work(manager, change);
  });
}

function auditDetails(change: SettingChangeEntity): Record<string, unknown> {
  return {
    key: change.settingKey,
    state: change.state,
    version: change.version,
    value: change.followsEnvironment ? null : change.value,
    followsEnvironment: change.followsEnvironment,
    restoresChangeId: change.restoresChangeId,
    requestedBy: change.requestedBy,
    secondPersonRequired: change.secondPersonRequired,
  };
}
