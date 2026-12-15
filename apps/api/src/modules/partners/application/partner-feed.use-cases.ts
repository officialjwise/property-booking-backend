import { Injectable } from '@nestjs/common';
import {
  PAGINATION_DEFAULT_LIMIT,
  PartnerFeedChangeKind,
  asIsoDateTime,
  type CursorPageQuery,
  type PartnerFeedChange,
  type PartnerFeedPage,
  type PartnerProfileView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { invalidCursor } from '@/common/pagination/cursor';
import { PartnerChangeRows } from './partner-change-rows';
import { PartnerAccess, type PartnerRequest } from './partner-access';
import { PartnerOffer } from './partner-offer';

/** The feed's position: the last sequence read, opaque to the partner. */
export function encodeFeedCursor(sequence: string): string {
  return Buffer.from(JSON.stringify({ s: sequence })).toString('base64url');
}

/** `VALIDATION_FAILED` for anything that is not a feed cursor this API issued. */
export function decodeFeedCursor(cursor: string | undefined): string {
  if (cursor === undefined) return '0';
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null && 's' in parsed) {
      const { s } = parsed;
      if (typeof s === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(s)) {
        return s;
      }
    }
  } catch {
    // fall through to the uniform rejection
  }
  throw invalidCursor();
}

/**
 * `GET /partner/listing-changes` (PRT-008 to PRT-013, INV-E1 to INV-E3).
 *
 * The calling partner's own changes after its cursor, oldest first. The
 * partner comes from its credential, never from the request, and the
 * changes read are its own rows alone. Each `upsert` is offered again at
 * this instant through the partner's scope; one no longer offered is served
 * as a `delete`, so a page never carries a listing that is not offered now
 * (PRT-011). A page holds at most what is left of the partner's daily
 * volume.
 */
@Injectable()
export class ReadPartnerFeedUseCase {
  constructor(
    private readonly access: PartnerAccess,
    private readonly offer: PartnerOffer,
    private readonly changes: PartnerChangeRows,
  ) {}

  execute(request: PartnerRequest, query: CursorPageQuery): Promise<PartnerFeedPage> {
    const asked = query.limit ?? PAGINATION_DEFAULT_LIMIT;
    return this.access.serve(request, async (manager, caller, volumeLeft) => {
      // Inside the served work, so a bad cursor is logged against the partner.
      const after = decodeFeedCursor(query.cursor);
      const limit = Math.min(asked, volumeLeft);
      const rows = await this.changes.after(manager, caller.partner.id, after, limit + 1);
      const hasNextPage = rows.length > limit;
      const page = hasNextPage ? rows.slice(0, limit) : rows;
      const items: PartnerFeedChange[] = [];
      for (const row of page) {
        const listingId = row.listingId as Uuid;
        const listing =
          row.change === PartnerFeedChangeKind.Upsert
            ? await this.offer.of(manager, row.listingId, caller.scope)
            : null;
        items.push(
          listing === null
            ? { sequence: row.sequence, listingId, change: PartnerFeedChangeKind.Delete }
            : { sequence: row.sequence, listingId, change: PartnerFeedChangeKind.Upsert, listing },
        );
      }
      const last = page[page.length - 1];
      return {
        result: {
          items,
          pageInfo: {
            nextCursor: encodeFeedCursor(last?.sequence ?? after),
            hasNextPage,
            limit,
          },
        },
        itemsServed: items.length,
      };
    });
  }
}

/**
 * `GET /partner/profile`: what the calling partner holds now. It serves no
 * listing, so the daily volume never refuses it.
 */
@Injectable()
export class GetPartnerProfileUseCase {
  constructor(private readonly access: PartnerAccess) {}

  execute(request: PartnerRequest): Promise<PartnerProfileView> {
    return this.access.serveUnmetered(request, (caller) => ({
      partnerId: caller.partner.id as Uuid,
      legalName: caller.partner.legalName,
      fields: caller.scope.fields,
      intents: caller.scope.intents,
      rateLimitPerMinute: caller.partner.rateLimitPerMinute,
      dailyItemVolume: caller.partner.dailyItemVolume,
      // Access needs a contract in force, so it is set here.
      contractEndsAt: asIsoDateTime(caller.partner.contractEndsAt!),
      environment: caller.credential.environment,
    }));
  }
}
