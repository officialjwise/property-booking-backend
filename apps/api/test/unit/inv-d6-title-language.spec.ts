import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * INV-D6: no interface describes an accepted offer as a transfer of title.
 * The platform advertises and arranges; it never conveys ownership, and no
 * response, field or description may say it does. An inspection, recorded:
 * every word the API and its contracts publish is read here.
 */
const ROOT = resolve(__dirname, '../../../..');

/** Phrasing that would describe an offer, a sale or a booking as conveying title. */
const TITLE_TRANSFER =
  /transfer(?:s|red|ring)?\s+(?:of\s+)?(?:the\s+)?(?:title|ownership|deed)|title\s+(?:is\s+)?(?:transfer|pass|conve)|ownership\s+(?:is\s+)?(?:transferred|passes|conveyed)|conveys?\s+(?:the\s+)?(?:title|ownership)/i;

function published(): Array<{ readonly where: string; readonly text: string }> {
  const contracts = resolve(ROOT, 'packages/contracts/src');
  const sources = readdirSync(contracts, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({
      where: `packages/contracts/src/${file}`,
      text: readFileSync(resolve(contracts, file), 'utf8'),
    }));
  return [
    {
      where: 'docs/api/openapi.json',
      text: readFileSync(resolve(ROOT, 'docs/api/openapi.json'), 'utf8'),
    },
    ...sources,
  ];
}

describe('INV-D6: no interface describes an accepted offer as a transfer of title', () => {
  it.each([
    ['Accepting the offer transfers title to the buyer', true],
    ['Ownership is transferred on acceptance', true],
    ['The deed conveys title', true],
    ['A transfer of ownership happens at completion', true],
    ['The listing was let or sold', false],
    ['The organization owns the property', false],
  ])('recognises "%s" as title-transfer language: %s', (sentence, matches) => {
    expect(TITLE_TRANSFER.test(sentence)).toBe(matches);
  });

  it('finds none in the OpenAPI document or the contracts package', () => {
    const offending = published()
      .filter(({ text }) => TITLE_TRANSFER.test(text))
      .map(({ where, text }) => `${where}: ${TITLE_TRANSFER.exec(text)?.[0] ?? ''}`);
    expect(offending).toEqual([]);
  });
});
