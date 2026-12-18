import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { holdsRole, isNotImpersonated, isNotSelf } from './rules';

type SettingAction =
  'setting.read' | 'setting.change' | 'setting_change.approve' | 'setting_change.refuse';

/** Who keeps the platform's settings: administrators only. */
const SETTING_KEEPERS = [PlatformRole.Administrator];

/**
 * Settings and feature switches. ADM-028 to ADM-032.
 *
 * Administrators read and change them, in person, never while impersonating.
 * A change that needs a second person (ADM-032) is applied by an
 * administrator who did not ask for it; any administrator may refuse one, the
 * one who asked included, which is withdrawing it.
 */
export const SETTING_POLICIES: AreaPolicies<SettingAction> = {
  'setting.read': (subject) => holdsRole(subject, SETTING_KEEPERS),
  'setting.change': (subject) =>
    firstDenial(
      () => holdsRole(subject, SETTING_KEEPERS),
      () => isNotImpersonated(subject),
    ),
  'setting_change.approve': (subject, change) =>
    firstDenial(
      () => holdsRole(subject, SETTING_KEEPERS),
      () => isNotImpersonated(subject),
      () => isNotSelf(subject, change.requestedBy),
    ),
  'setting_change.refuse': (subject) =>
    firstDenial(
      () => holdsRole(subject, SETTING_KEEPERS),
      () => isNotImpersonated(subject),
    ),
};
