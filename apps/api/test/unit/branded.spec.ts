import {
  asCurrencyCode,
  asIsoDate,
  asIsoDateTime,
  asTimeZoneId,
  asUuid,
  isIsoDate,
  isUuid,
} from '@officialjwise/property-booking-contracts';

describe('branded primitives', () => {
  describe('UUID', () => {
    it('accepts a real UUID', () => {
      expect(isUuid('018f3a2b-4c5d-7e6f-8a9b-0c1d2e3f4a5b')).toBe(true);
      expect(() => asUuid('018f3a2b-4c5d-7e6f-8a9b-0c1d2e3f4a5b')).not.toThrow();
    });

    it('rejects anything else', () => {
      expect(isUuid('not-a-uuid')).toBe(false);
      expect(isUuid('018f3a2b4c5d7e6f8a9b0c1d2e3f4a5b')).toBe(false);
      expect(() => asUuid('1')).toThrow(/Not a UUID/);
    });
  });

  describe('calendar date', () => {
    it('accepts a real date', () => {
      expect(isIsoDate('2026-12-02')).toBe(true);
    });

    it('rejects a date that matches the shape but does not exist', () => {
      // The common bug: a regex says 2026-02-31 is fine. It is not.
      expect(isIsoDate('2026-02-31')).toBe(false);
      expect(isIsoDate('2026-13-01')).toBe(false);
      expect(() => asIsoDate('2026-02-31')).toThrow(/calendar date/);
    });

    it('rejects an instant offered as a date', () => {
      expect(isIsoDate('2026-12-02T00:00:00Z')).toBe(false);
    });

    it('accepts a leap day in a leap year and rejects it otherwise', () => {
      expect(isIsoDate('2028-02-29')).toBe(true);
      expect(isIsoDate('2027-02-29')).toBe(false);
    });
  });

  describe('currency code', () => {
    it('upper-cases and validates', () => {
      expect(asCurrencyCode('ghs')).toBe('GHS');
      expect(() => asCurrencyCode('GHSX')).toThrow(/ISO 4217/);
    });
  });

  describe('time zone', () => {
    it('accepts an IANA identifier', () => {
      expect(asTimeZoneId('Africa/Accra')).toBe('Africa/Accra');
      expect(asTimeZoneId('Europe/London')).toBe('Europe/London');
    });

    it('rejects an offset or an invented name', () => {
      expect(() => asTimeZoneId('GMT+1')).toThrow(/IANA/);
      expect(() => asTimeZoneId('Mars/Olympus')).toThrow(/IANA/);
    });
  });

  describe('instant', () => {
    it('normalises to UTC ISO form', () => {
      expect(asIsoDateTime('2026-12-02T09:30:00+01:00')).toBe('2026-12-02T08:30:00.000Z');
      expect(asIsoDateTime(new Date(Date.UTC(2026, 11, 2)))).toBe('2026-12-02T00:00:00.000Z');
    });

    it('rejects nonsense', () => {
      expect(() => asIsoDateTime('yesterday')).toThrow(/valid instant/);
    });
  });
});
