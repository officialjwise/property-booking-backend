import {
  asIsoDateTime,
  asUuid,
  SettingKind,
  type FeatureFlagView,
  type SettingChangeView,
  type SettingView,
} from '@officialjwise/property-booking-contracts';
import { needsSecondPerson, SWITCH_KEYS } from '../application/catalogue';
import type { FeatureFlagRecord } from '../application/feature-flags';
import type { SettingRecord } from '../application/setting-changes';
import type { SettingChangeEntity } from '../infrastructure/setting-change.entity';

/** Response builders, each field chosen by name. */
export function presentSettingChange(change: SettingChangeEntity): SettingChangeView {
  return {
    id: asUuid(change.id),
    key: change.settingKey,
    value: change.followsEnvironment ? null : change.value,
    followsEnvironment: change.followsEnvironment,
    reason: change.reason,
    requestedBy: asUuid(change.requestedBy),
    requestedAt: asIsoDateTime(change.requestedAt),
    secondPersonRequired: change.secondPersonRequired,
    state: change.state,
    decidedBy: change.decidedBy ? asUuid(change.decidedBy) : null,
    decidedAt: change.decidedAt ? asIsoDateTime(change.decidedAt) : null,
    decisionReason: change.decisionReason,
    version: change.version,
    restoresChangeId: change.restoresChangeId ? asUuid(change.restoresChangeId) : null,
  };
}

export function presentSetting({
  definition,
  environmentValue,
  current,
  pending,
}: SettingRecord): SettingView {
  const followsEnvironment = current === null || current.followsEnvironment;
  const isSwitch = definition.kind === SettingKind.FeatureSwitch;
  // A switch follows the environment until it is turned off, and reads
  // `true` while it does; a number is the environment's or the change's.
  const value = isSwitch
    ? current?.value !== false
    : followsEnvironment
      ? environmentValue
      : (current?.value ?? null);
  return {
    key: definition.key,
    kind: definition.kind,
    category: definition.category,
    description: definition.description,
    unit: isSwitch ? null : definition.unit,
    minimum: isSwitch ? null : definition.minimum,
    maximum: isSwitch ? null : definition.maximum,
    nullable: !isSwitch && definition.nullable,
    environmentValue,
    value,
    followsEnvironment,
    effective: isSwitch ? environmentValue === true && value === true : value,
    version: current?.version ?? 0,
    changedBy: current ? asUuid(current.decidedBy) : null,
    changedAt: current ? asIsoDateTime(current.decidedAt) : null,
    secondPersonRequired: needsSecondPerson(definition),
    pendingChange: pending ? presentSettingChange(pending) : null,
  };
}

export function presentFeatureFlag({
  definition,
  environmentEnabled,
  switchChange,
  enabled,
}: FeatureFlagRecord): FeatureFlagView {
  return {
    flag: definition.flag,
    variable: definition.variable,
    description: definition.description,
    gate: definition.gate,
    refusedInProduction: definition.refusedInProduction,
    environmentEnabled,
    switchKey: definition.switchable === null ? null : SWITCH_KEYS[definition.switchable],
    enabled,
    switchedBy: switchChange ? asUuid(switchChange.decidedBy) : null,
    switchedAt: switchChange ? asIsoDateTime(switchChange.decidedAt) : null,
  };
}
