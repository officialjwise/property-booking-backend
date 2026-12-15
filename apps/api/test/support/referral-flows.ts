import {
  ReferralConversionKind,
  ReferralTargetKind,
  type ReferralArrivalView,
  type ReferralLinkView,
} from '@officialjwise/property-booking-contracts';
import {
  ApproveReferralTermsUseCase,
  ClaimReferralArrivalUseCase,
  IssueReferralLinkUseCase,
  RecordReferralArrivalUseCase,
} from '../../src/modules/partners/application/referral.use-cases';
import type { Subject, UserSubject } from '../../src/modules/authorization/public';
import { feeAdministrator } from './fee-flows';
import type { ApplicationHarness } from './identity-harness';

/** A browser's user agent: counted, unless the caller is excluded. */
export const BROWSER =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';

/** A partner's referral terms, approved by a platform administrator. */
export async function referralTerms(
  harness: ApplicationHarness,
  partnerId: string,
  conversionKind: ReferralConversionKind = ReferralConversionKind.Enquiry,
): Promise<number> {
  const administrator = await (await feeAdministrator(harness)).subject();
  const terms = await harness.moduleRef
    .get(ApproveReferralTermsUseCase)
    .execute(administrator, partnerId, { conversionKind });
  return terms.version;
}

/** A signed link to a listing for a partner, issued by a platform administrator. */
export async function listingLink(
  harness: ApplicationHarness,
  partnerId: string,
  listingId: string,
  campaign?: string,
): Promise<ReferralLinkView> {
  const administrator = await (await feeAdministrator(harness)).subject();
  return harness.moduleRef.get(IssueReferralLinkUseCase).execute(administrator, partnerId, {
    targetKind: ReferralTargetKind.Listing,
    target: listingId,
    ...(campaign === undefined ? {} : { campaign }),
  });
}

/**
 * `POST /referral-arrivals` with a link's parameters, as the frontend sends
 * them. `null` sends no user agent at all: `undefined` would take the default.
 */
export function arrive(
  harness: ApplicationHarness,
  link: ReferralLinkView,
  subject: Subject,
  userAgent: string | null = BROWSER,
): Promise<ReferralArrivalView> {
  return harness.moduleRef.get(RecordReferralArrivalUseCase).execute(
    subject,
    {
      partnerId: link.partnerId,
      targetKind: link.targetKind,
      target: link.target,
      ...(link.campaign === null ? {} : { campaign: link.campaign }),
      signature: link.signature,
    },
    userAgent ?? undefined,
  );
}

/** `POST /referral-arrivals/claims`. */
export function claim(harness: ApplicationHarness, subject: UserSubject, token: string) {
  return harness.moduleRef.get(ClaimReferralArrivalUseCase).execute(subject, token);
}
