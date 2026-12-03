import { CONTACT_MASK, scanForContactDetails } from './contact-detection';

/** LEAD-025: contact details written into free text, including disguised ones. */
describe('contact details in free text (LEAD-025)', () => {
  it.each([
    'Email me at kofi.mensah@example.com please',
    'kofi dot mensah at gmail dot com',
    'kofi (at) gmail [dot] com',
    'Call 024 123 4567 after six',
    'Call +233 24 123 4567',
    'my number is 0-2-4-1-2-3-4-5-6-7',
    'zero two four one two three four five six seven',
    'WhatsApp: kofi_rentals',
    'find me on t.me/kofirentals',
    'Ring 233241234567 any time',
  ])('finds and masks: %s', (text) => {
    const scan = scanForContactDetails(text);
    expect(scan.detected).toBe(true);
    expect(scan.masked).toContain(CONTACT_MASK);
    expect(scan.masked).not.toMatch(/\d{7,}|@example|gmail/);
  });

  it.each([
    'Three bedrooms, two bathrooms, 1,200 square metres.',
    'The rent is GHS 4,500 a month, two months in advance.',
    'Could I see it on 12 March 2027 at 10:00?',
    'Is the flat on the 3rd floor, unit 14B?',
    'I saw it on the app and it looks great.',
  ])('leaves ordinary text alone: %s', (text) => {
    expect(scanForContactDetails(text)).toEqual({ detected: false, masked: text });
  });
});
