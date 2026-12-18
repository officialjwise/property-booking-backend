import { Inject, Injectable } from '@nestjs/common';
import {
  ChannelAdapterStatus,
  asIsoDateTime,
  emptyPage,
  type ChannelAdapterView,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { decodeCursor, pageLimit } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { PlatformSettings } from '@/modules/settings/public';
import { PLATFORM_SETTING } from './partner-support';

/**
 * PRT-023 to PRT-026, INV-E4: channel synchronization, gated.
 *
 * Outbound or two-way synchronization with an external marketplace is P2,
 * behind `FEATURE_CHANNEL_SYNC`, off by default and refused in production
 * at boot until [GATE-PARTNER] closes: a signed agreement, issued partner
 * credentials and passing end-to-end adapter tests. No adapter for any
 * marketplace is built, and no work on one is scheduled (PRT-026).
 *
 * There is one slot, for an outbound channel, and nothing fills it. Its
 * status is `unconfigured`, whether the switch is on or off, because the
 * contract has no other word: nothing here can say connected, pending or
 * syncing. An adapter that could would need a live credential check behind
 * the label (INV-E).
 */
const SLOTS: readonly { readonly code: string; readonly reason: string }[] = [
  {
    code: 'outbound-channel',
    reason:
      'No channel adapter is built. Synchronization needs a signed agreement, issued credentials and passing end-to-end adapter tests [GATE-PARTNER].',
  },
];

/** `GET /admin/channel-adapters`. Platform administrators. */
@Injectable()
export class ListChannelAdaptersUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly settings: PlatformSettings,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<ChannelAdapterView>> {
    this.authorization.ensure(subject, Action.PartnerRead, PLATFORM_SETTING);
    const limit = pageLimit(query);
    if (query.cursor !== undefined) {
      // Every slot fits one page, so no cursor this API issued follows it.
      decodeCursor(query.cursor);
      return emptyPage(limit);
    }
    const checkedAt = asIsoDateTime(this.clock.now());
    // On in the environment and not switched off (ADM-030).
    const featureEnabled = await this.settings.featureOn('channelSync');
    return {
      items: SLOTS.slice(0, limit).map((slot) => ({
        code: slot.code,
        status: ChannelAdapterStatus.Unconfigured,
        reason: slot.reason,
        featureEnabled,
        checkedAt,
      })),
      pageInfo: { nextCursor: null, hasNextPage: false, limit },
    };
  }
}
