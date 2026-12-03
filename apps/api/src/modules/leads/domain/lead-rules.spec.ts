import { LeadStatus, OfferSide, OfferStatus } from '@officialjwise/property-booking-contracts';
import {
  LEAD_TRANSITIONS,
  advancedBy,
  answeringSide,
  canMoveLead,
  isOpenLead,
  offerStatusAt,
} from './lead-rules';

const ALL = Object.values(LeadStatus);

describe('lead rules (LEAD-006, LEAD-016, LEAD-017)', () => {
  it('moves only along the defined transitions, and an archived lead never moves', () => {
    for (const from of ALL) {
      for (const to of ALL) {
        expect(canMoveLead(from, to)).toBe(LEAD_TRANSITIONS[from].includes(to));
      }
      expect(canMoveLead(from, from)).toBe(false);
    }
    expect(LEAD_TRANSITIONS[LeadStatus.Archived]).toEqual([]);
    expect(LEAD_TRANSITIONS[LeadStatus.Won]).toEqual([LeadStatus.Archived]);
    expect(LEAD_TRANSITIONS[LeadStatus.Lost]).toEqual([LeadStatus.Archived]);
  });

  it('is open until won, lost or archived', () => {
    const closed: readonly LeadStatus[] = [LeadStatus.Won, LeadStatus.Lost, LeadStatus.Archived];
    expect(ALL.filter(isOpenLead)).toEqual(ALL.filter((status) => !closed.includes(status)));
  });

  it('advances with a confirmed viewing or an offer, and never backwards', () => {
    expect(advancedBy(LeadStatus.New, 'viewing_confirmed')).toBe(LeadStatus.ViewingArranged);
    expect(advancedBy(LeadStatus.Contacted, 'offer_made')).toBe(LeadStatus.OfferInProgress);
    expect(advancedBy(LeadStatus.OfferInProgress, 'viewing_confirmed')).toBeNull();
    expect(advancedBy(LeadStatus.ViewingArranged, 'viewing_confirmed')).toBeNull();
    expect(advancedBy(LeadStatus.Won, 'offer_made')).toBeNull();
  });

  it('lapses an unanswered offer at its expiry, and leaves a settled one alone', () => {
    const expiresAt = new Date('2026-12-10T12:00:00.000Z');
    const before = new Date('2026-12-10T11:59:59.999Z');
    expect(offerStatusAt({ status: OfferStatus.Submitted, expiresAt }, before)).toBe(
      OfferStatus.Submitted,
    );
    expect(offerStatusAt({ status: OfferStatus.Submitted, expiresAt }, expiresAt)).toBe(
      OfferStatus.Lapsed,
    );
    expect(offerStatusAt({ status: OfferStatus.UnderConsideration, expiresAt }, expiresAt)).toBe(
      OfferStatus.Lapsed,
    );
    expect(offerStatusAt({ status: OfferStatus.Accepted, expiresAt }, expiresAt)).toBe(
      OfferStatus.Accepted,
    );
  });

  it('is answered by the other side', () => {
    expect(answeringSide(OfferSide.Offeror)).toBe(OfferSide.Organization);
    expect(answeringSide(OfferSide.Organization)).toBe(OfferSide.Offeror);
  });
});
