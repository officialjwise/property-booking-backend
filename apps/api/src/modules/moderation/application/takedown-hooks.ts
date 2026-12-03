import { Injectable } from '@nestjs/common';
import type { ModeratedContentType } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';

/** Content just taken down, inside the take-down's transaction. */
export interface TakenDown {
  readonly contentType: ModeratedContentType;
  readonly contentId: string;
  readonly organizationId: string;
}

export type TakedownHook = (manager: EntityManager, takenDown: TakenDown) => Promise<void>;

/**
 * Lets a surface that holds a copy of content drop it in the same
 * transaction as the take-down, so the copy and the take-down commit
 * together (SEA-027): the search index purges a listing removed for legal or
 * safety reasons synchronously, not on the event cadence. Everything else
 * follows `ModerationEvent.ContentTakenDown` as before. A hook that throws
 * rolls the take-down back.
 */
@Injectable()
export class TakedownHooks {
  private readonly hooks: TakedownHook[] = [];

  onTakedown(hook: TakedownHook): void {
    this.hooks.push(hook);
  }

  async takenDown(manager: EntityManager, takenDown: TakenDown): Promise<void> {
    for (const hook of this.hooks) {
      await hook(manager, takenDown);
    }
  }
}
