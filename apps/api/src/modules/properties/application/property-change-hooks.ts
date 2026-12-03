import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { PropertyEntity, UnitEntity } from '../infrastructure/property.entities';

/** What changed about a property, for whatever depends on it. */
export interface PropertyChange {
  readonly kind: 'updated' | 'archived';
  /** The row as it was, and as it is now. */
  readonly before: Readonly<PropertyEntity>;
  readonly after: Readonly<PropertyEntity>;
  /** For `updated`: which parts of the model changed. */
  readonly changed: readonly PropertyPart[];
  readonly actorId: string;
  readonly at: Date;
}

export type PropertyPart = 'address' | 'coordinates' | 'timeZone' | 'land';

export interface UnitArchived {
  readonly unit: Readonly<UnitEntity>;
  readonly actorId: string;
  readonly at: Date;
}

export type PropertyChangeHook = (manager: EntityManager, change: PropertyChange) => Promise<void>;
export type UnitArchivedHook = (manager: EntityManager, change: UnitArchived) => Promise<void>;

/**
 * Lets a module that depends on properties react to a change inside the
 * changing transaction, without properties depending on it in turn: listings
 * write a revision when a published listing's address changes, and withdraw
 * what an archived property or unit carried (PROP-009, PROP-014). Hooks run
 * in registration order; a hook that throws rolls the change back.
 */
@Injectable()
export class PropertyChangeHooks {
  private readonly propertyHooks: PropertyChangeHook[] = [];
  private readonly unitHooks: UnitArchivedHook[] = [];

  onPropertyChange(hook: PropertyChangeHook): void {
    this.propertyHooks.push(hook);
  }

  onUnitArchived(hook: UnitArchivedHook): void {
    this.unitHooks.push(hook);
  }

  async propertyChanged(manager: EntityManager, change: PropertyChange): Promise<void> {
    for (const hook of this.propertyHooks) {
      await hook(manager, change);
    }
  }

  async unitArchived(manager: EntityManager, change: UnitArchived): Promise<void> {
    for (const hook of this.unitHooks) {
      await hook(manager, change);
    }
  }
}
