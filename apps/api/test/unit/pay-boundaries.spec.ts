import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { SENSITIVE_KEY_LIST } from '../../src/common/logging/redaction';

/**
 * PAY-001 and PAY-002, the boundaries every payment feature sits inside.
 * Inspections, recorded: every word and every field the API, its contracts
 * and its schema publish is read here.
 */
const ROOT = resolve(__dirname, '../../../..');

function filesUnder(directory: string, suffix: string): Array<{ where: string; text: string }> {
  const base = resolve(ROOT, directory);
  return readdirSync(base, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith(suffix))
    .map((file) => ({
      where: `${directory}/${file}`,
      text: readFileSync(resolve(base, file), 'utf8'),
    }));
}

function openApi(): { where: string; text: string } {
  return {
    where: 'docs/api/openapi.json',
    text: readFileSync(resolve(ROOT, 'docs/api/openapi.json'), 'utf8'),
  };
}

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

  it('finds none in the OpenAPI document or the contracts package', () => {
    const offending = [openApi(), ...filesUnder('packages/contracts/src', '.ts')]
      .filter(({ text }) => CUSTODY.test(text))
      .map(({ where, text }) => `${where}: ${CUSTODY.exec(text)?.[0] ?? ''}`);
    expect(offending).toEqual([]);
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
