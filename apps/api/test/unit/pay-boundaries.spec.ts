import { SENSITIVE_KEY_LIST } from '../../src/common/logging/redaction';
import {
  filesUnder,
  openApi,
  postmanCollection,
  sourceStrings,
  stringsOf,
  type Text,
} from '../support/published-text';

/**
 * PAY-001 and PAY-002, the boundaries every payment feature sits inside.
 * Inspections, recorded: every word and every field the API, its contracts
 * and its schema publish is read here.
 */

/**
 * Words that would describe the platform as holding client money, taking
 * deposits, lending, or being a bank: what it is not (PAY-001, ADR-0004).
 */
const CUSTODY =
  /\bescrow|\bcustod(?:y|ian|ial)\b|\be-?wallets?\b|\bdeposit[- ]tak(?:ing|er)\b|\btakes? deposits\b|\b(?:licensed|regulated) financial institution\b|\bbanking (?:licen[cs]e|services)\b|\bstored (?:value|balance)\b|\b(?:your|available|wallet) balance\b|\blending\b/i;

/**
 * A field that would carry card data: a full number, a security code, an
 * expiry or magnetic-stripe track data (PAY-002). Card entry happens in the
 * provider's own hosted fields; none of these ever reaches this service.
 */
const CARD_FIELD =
  /^(?:card_?number|card_?no|pan|primary_?account_?number|cvv2?|cvc2?|cid|security_?code|card_?security_?code|track_?data|track_?[12]|mag_?stripe|expiry(?:_?(?:month|year|date))?|exp_?(?:month|year)|card_?expiry)$/i;

function schemaPropertyNames(node: unknown, found: Set<string>): void {
  if (Array.isArray(node)) {
    node.forEach((child) => schemaPropertyNames(child, found));
    return;
  }
  if (typeof node !== 'object' || node === null) {
    return;
  }
  const record = node as Record<string, unknown>;
  const properties = record.properties;
  if (typeof properties === 'object' && properties !== null) {
    Object.keys(properties).forEach((name) => found.add(name));
  }
  const parameters = record.parameters;
  if (Array.isArray(parameters)) {
    for (const parameter of parameters) {
      const name = (parameter as { name?: unknown }).name;
      if (typeof name === 'string') {
        found.add(name);
      }
    }
  }
  Object.values(record).forEach((child) => schemaPropertyNames(child, found));
}

describe('PAY-001: nothing describes the platform as holding client money', () => {
  it.each([
    ['Funds are held in escrow until check-in', true],
    ['Your wallet balance', true],
    ['We act as custodian of guest funds', true],
    ['A licensed financial institution', true],
    ['The platform takes deposits from guests', true],
    ['The guest paid the total; the host is owed its share', false],
    ['A refund settled by the provider', false],
    ['The beneficiary’s bank returned the payout', false],
  ])('recognises "%s" as custody language: %s', (sentence, matches) => {
    expect(CUSTODY.test(sentence)).toBe(matches);
  });

  const offendingIn = (surfaces: readonly Text[]): string[] =>
    surfaces
      .filter(({ text }) => CUSTODY.test(text))
      .map(({ where, text }) => `${where}: ${CUSTODY.exec(text)?.[0] ?? ''}`);

  it('finds none in the OpenAPI document or the contracts package', () => {
    expect(offendingIn([openApi(), ...filesUnder('packages/contracts/src', '.ts')])).toEqual([]);
  });

  /**
   * FEE-013: "no interface implies otherwise". Everything a user can read,
   * as built: the OpenAPI document's descriptions and examples, the Postman
   * collection's, and every string the API's source holds, which is the
   * text of every notice, email and error it sends, and of every notice
   * version a migration or the seed writes. Comments are not read.
   *
   * Not read: this repository's own design documents (`docs/`, ADRs, the
   * specification, the prompts, the evidence files). They discuss custody
   * wording in order to rule it out, and no user reads them. The product
   * owner's decision, recorded in the phase 8 evidence file.
   */
  it('finds none in anything a user can read: Postman, and every notice, email and message the API can send (FEE-013)', () => {
    const strings = sourceStrings();
    expect(offendingIn([postmanCollection(), ...strings])).toEqual([]);

    // The scan reads what it claims to: an email, a migrated notice and a seeded one.
    const texts = strings.map(({ text }) => text);
    expect(texts).toContain('Confirm your email address');
    expect(texts.some((text) => text.includes('Accepting this offer begins a process.'))).toBe(
      true,
    );
    expect(strings.some(({ where }) => where.includes('/database/seeds/'))).toBe(true);
    expect(postmanCollection().text).toContain('"item"');
  });

  it('reads a string, never a comment, so a note on why a word is avoided is not the word used', () => {
    const found = stringsOf(
      'notice.ts',
      [
        '// Not "escrow": the platform holds no client money (FEE-013).',
        "export const NOTICE = 'Funds are held in escrow until check-in';",
        'export const EMAIL = `Your wallet balance is ${0}`;',
      ].join('\n'),
    );
    expect(offendingIn(found)).toEqual(['notice.ts:2: escrow', 'notice.ts:3: wallet balance']);
  });
});

describe('PAY-002: no card number, security code or track data is ever received or stored', () => {
  it.each([
    ['cardNumber', true],
    ['card_number', true],
    ['pan', true],
    ['cvv', true],
    ['cvc2', true],
    ['securityCode', true],
    ['trackData', true],
    ['expiryMonth', true],
    ['amountMinor', false],
    ['providerReference', false],
    ['panorama', false],
    ['expiresAt', false],
  ])('recognises %s as a card field: %s', (name, matches) => {
    expect(CARD_FIELD.test(name)).toBe(matches);
  });

  it('has no card-shaped property or parameter in the OpenAPI document', () => {
    const names = new Set<string>();
    schemaPropertyNames(JSON.parse(openApi().text), names);
    expect(names.size).toBeGreaterThan(100);
    expect([...names].filter((name) => CARD_FIELD.test(name))).toEqual([]);
  });

  it('declares no card-shaped field on any DTO or contract type', () => {
    const declarations = /^\s*(?:readonly\s+)?([A-Za-z_][A-Za-z0-9_]*)[!?]?\s*:/gm;
    const offending: string[] = [];
    for (const { where, text } of [
      ...filesUnder('apps/api/src', '.dto.ts'),
      ...filesUnder('packages/contracts/src', '.ts'),
    ]) {
      for (const match of text.matchAll(declarations)) {
        if (CARD_FIELD.test(match[1]!)) {
          offending.push(`${where}: ${match[1]}`);
        }
      }
    }
    expect(offending).toEqual([]);
  });

  it('creates no card-shaped column in any migration', () => {
    const columns =
      /^\s+([a-z_][a-z0-9_]*)\s+(?:text|varchar|char|bytea|bigint|integer|smallint|jsonb)/gm;
    const offending: string[] = [];
    for (const { where, text } of filesUnder(
      'apps/api/src/infrastructure/database/migrations',
      '.ts',
    )) {
      for (const match of text.matchAll(columns)) {
        if (CARD_FIELD.test(match[1]!)) {
          offending.push(`${where}: ${match[1]}`);
        }
      }
    }
    expect(offending).toEqual([]);
  });

  it('redacts every card field from logs, should one ever arrive', () => {
    for (const key of ['cardNumber', 'pan', 'cvv', 'cvc', 'securityCode', 'trackData']) {
      expect(SENSITIVE_KEY_LIST).toContain(key);
    }
  });
});
