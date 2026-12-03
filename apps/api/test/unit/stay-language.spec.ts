import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Phase 6, "do not": a quote or a hold is never described as a confirmed
 * booking, in any field or message. A quote is a price for a window and a
 * hold is inventory for a few minutes; only a payment the provider has
 * verified confirms a stay (BOOK-003, BOOK-006, BOOK-016, BOOK-019). An
 * inspection, recorded: every field, value and word the OpenAPI document
 * gives the quote and hold operations, and every word of the contracts
 * package.
 */
const ROOT = resolve(__dirname, '../../../..');

/** A sentence saying a quote or a hold is, or has become, a confirmed stay. */
const CLAIMS_CONFIRMED =
  /\b(?:quotes?|holds?)\b[^.;:!?]*?\b(?:is|are|was|were|becomes?|became)\s+(?:now\s+)?(?:an?\s+)?(?:confirmed|booked|reserved|guaranteed|booking|reservation)\b/i;

/** A field name or value that would read as a booking's. */
const BOOKING_WORD = /book|confirm|reserv|reference/i;

const QUOTE_AND_HOLD_PATHS = [
  '/api/v1/stay-quotes',
  '/api/v1/stay-quotes/{quoteId}',
  '/api/v1/stay-holds',
  '/api/v1/stay-holds/{holdId}',
];

interface SchemaNode {
  readonly $ref?: string;
  readonly description?: string;
  readonly enum?: readonly unknown[];
  readonly items?: SchemaNode;
  readonly allOf?: readonly SchemaNode[];
  readonly oneOf?: readonly SchemaNode[];
  readonly properties?: Readonly<Record<string, SchemaNode>>;
}

interface Operation {
  readonly summary?: string;
  readonly description?: string;
  readonly responses?: Readonly<
    Record<string, { description?: string; content?: Record<string, { schema?: SchemaNode }> }>
  >;
}

interface OpenApiDocument {
  readonly paths: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
  readonly components: { readonly schemas: Readonly<Record<string, SchemaNode>> };
}

const document = JSON.parse(
  readFileSync(resolve(ROOT, 'docs/api/openapi.json'), 'utf8'),
) as OpenApiDocument;

/** What the quote and hold operations publish: their words, and the schemas they answer with. */
function quoteAndHoldSurface(): {
  readonly sentences: string[];
  readonly names: string[];
  readonly values: string[];
} {
  const sentences: string[] = [];
  const names: string[] = [];
  const values: string[] = [];
  const seen = new Set<string>();
  const visit = (node: SchemaNode | undefined): void => {
    if (!node) {
      return;
    }
    if (node.$ref) {
      const name = node.$ref.split('/').at(-1)!;
      if (!seen.has(name)) {
        seen.add(name);
        visit(document.components.schemas[name]);
      }
      return;
    }
    if (node.description) {
      sentences.push(node.description);
    }
    values.push(...(node.enum ?? []).map(String));
    visit(node.items);
    for (const part of [...(node.allOf ?? []), ...(node.oneOf ?? [])]) {
      visit(part);
    }
    for (const [name, property] of Object.entries(node.properties ?? {})) {
      names.push(name);
      visit(property);
    }
  };
  for (const path of QUOTE_AND_HOLD_PATHS) {
    for (const operation of Object.values(document.paths[path] ?? {})) {
      sentences.push(operation.summary ?? '', operation.description ?? '');
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        // Only what a success returns is the quote or the hold itself.
        if (status.startsWith('2')) {
          for (const media of Object.values(response.content ?? {})) {
            visit(media.schema);
          }
        }
      }
    }
  }
  return { sentences, names, values };
}

function contracts(): Array<{ readonly where: string; readonly text: string }> {
  const root = resolve(ROOT, 'packages/contracts/src');
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts'))
    .map((file) => ({
      where: `packages/contracts/src/${file}`,
      text: readFileSync(resolve(root, file), 'utf8'),
    }));
}

describe('a quote or a hold is never described as a confirmed booking (phase 6)', () => {
  it.each([
    ['Your hold is confirmed', true],
    ['The quote is now a booking', true],
    ['Holds are reserved for you', true],
    ['A hold is not a booking', false],
    ['A quote holds no inventory and is not a booking: the dates may be gone', false],
    ['A hold a booking waits on is cancelled through the booking', false],
    ['After this it can be neither held nor booked', false],
  ])('recognises "%s" as a claim of confirmation: %s', (sentence, matches) => {
    expect(CLAIMS_CONFIRMED.test(sentence)).toBe(matches);
  });

  it('finds the quote and hold operations it is meant to read', () => {
    for (const path of QUOTE_AND_HOLD_PATHS) {
      expect({ path, found: path in document.paths }).toEqual({ path, found: true });
    }
    const { names } = quoteAndHoldSurface();
    expect(names).toEqual(expect.arrayContaining(['expiresAt', 'remainingSeconds', 'price']));
  });

  it('gives a quote or a hold no field and no value that reads as a booking’s', () => {
    const { names, values } = quoteAndHoldSurface();
    expect(names.filter((name) => BOOKING_WORD.test(name))).toEqual([]);
    expect(values.filter((value) => BOOKING_WORD.test(value))).toEqual([]);
  });

  it('finds no sentence calling either confirmed, in the OpenAPI document or the contracts package', () => {
    const offending = [
      ...quoteAndHoldSurface().sentences.map((text) => ({ where: 'docs/api/openapi.json', text })),
      ...contracts(),
    ]
      .filter(({ text }) => CLAIMS_CONFIRMED.test(text))
      .map(({ where, text }) => `${where}: ${CLAIMS_CONFIRMED.exec(text)?.[0] ?? ''}`);
    expect(offending).toEqual([]);
  });
});
