import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ts from 'typescript';
import {
  ROOT,
  fileAt,
  filesUnder,
  openApi,
  postmanCollection,
  sourceStrings,
  type Text,
} from '../support/published-text';

/**
 * INV-E5, PRT-025: no string the platform serves, publishes or documents
 * claims an integration with a named marketplace. No agreement and no
 * credentials exist with any, so none is named there at all: a name next to
 * the word "not" is one edit from a claim.
 *
 * The names are spelled backwards here, so this file is not itself a hit
 * for anyone searching the repository for them.
 */
const MARKETPLACES = [
  'moc.gnikoob',
  'bnbria',
  'evomthgir',
  'alpooz',
  'obrv',
  'aidepxe',
  'wolliz',
  'ogavirt',
  'adoga',
  'rosivdapirt',
  'tekramehtno',
  'asaqem',
  'ijij',
  'notanot',
  '42ytreporp',
  'orpytreporp',
].map((name) => [...name].reverse().join(''));

const NAMED = new RegExp(MARKETPLACES.map((name) => name.replace(/[.]/g, '\\.')).join('|'), 'i');

/**
 * The repository's own design documents, which state the requirement
 * itself: the specification, the phase prompt, and the traceability matrix
 * quoting PRT-025 and PRT-026. Read by its engineers, never served. The
 * product owner's decision for FEE-013's scan applies here too: the rule is
 * for what users read, and a document stating the rule would otherwise fail
 * it. A new file naming a marketplace fails the last test below until it is
 * reviewed and added here.
 */
const DESIGN_DOCUMENTS = [
  'docs/specs/SRS-PMTP-001.md',
  'docs/prompts/phase-08-distribution-and-analytics.md',
  'docs/requirements/traceability-matrix.md',
];

/** Files that are not text a person reads: images, the PDF, the lockfile. */
const NOT_TEXT = /\.(pdf|png|jpe?g|gif|ico|webp|woff2?|ttf|zip|gz|tgz)$|(^|\/)pnpm-lock\.yaml$/i;

describe('INV-E5, PRT-025: no claim of an integration with a named marketplace', () => {
  it('recognises each name, however it is cased', () => {
    expect(MARKETPLACES).toHaveLength(16);
    for (const name of MARKETPLACES) {
      expect(NAMED.test(name.toUpperCase())).toBe(true);
    }
  });

  it('names none in anything the platform serves or publishes', () => {
    const surfaces: Text[] = [
      // Every notice, email, error message and OpenAPI description the API can send.
      ...sourceStrings(),
      ...filesUnder('packages/contracts/src', '.ts'),
      openApi(),
      postmanCollection(),
      fileAt('.env.example'),
      fileAt('README.md'),
      ...filesUnder('docs/operations', '.md'),
    ];
    expect(surfaces.length).toBeGreaterThan(100);
    expect(
      surfaces
        .filter(({ text }) => NAMED.test(text))
        .map(({ where, text }) => `${where}: ${NAMED.exec(text)?.[0] ?? ''}`),
    ).toEqual([]);
  });

  it('names none in the built output', () => {
    // The contracts package is built before any test can run, since the API
    // resolves it from its build. The API's own build is there after
    // `pnpm build`, as in `pnpm verify`, and its source is scanned above.
    const built: Text[] = [
      ...filesUnder('packages/contracts/dist', '.js'),
      ...filesUnder('packages/contracts/dist', '.d.ts'),
      ...(existsSync(resolve(ROOT, 'apps/api/dist')) ? filesUnder('apps/api/dist', '.js') : []),
    ];
    expect(built.length).toBeGreaterThan(10);
    expect(
      built
        .filter(({ text }) => NAMED.test(text))
        .map(({ where, text }) => `${where}: ${NAMED.exec(text)?.[0] ?? ''}`),
    ).toEqual([]);
  });

  it('names one in no tracked file but the reviewed design documents', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((path) => path !== '' && !NOT_TEXT.test(path))
      .filter((path) => existsSync(resolve(ROOT, path)));
    expect(tracked.length).toBeGreaterThan(500);
    const naming = tracked.filter(
      (path) =>
        !path.endsWith('integration-claims.spec.ts') &&
        NAMED.test(readFileSync(resolve(ROOT, path), 'utf8')),
    );
    expect(naming.filter((path) => !DESIGN_DOCUMENTS.includes(path))).toEqual([]);
  });
});

/**
 * PRT-031: the platform does not scrape, copy, cache or republish anyone
 * else's listings, media or data, and no such capability is built. The
 * inspection, recorded: no package that fetches, drives or parses other
 * sites is installed, and nothing in the API calls out over HTTP at all.
 * A provider adapter that one day must call out is added below in a
 * reviewed change, by its file.
 */
const SCRAPING_PACKAGE =
  /^(?:puppeteer(?:-core)?|playwright(?:-core)?|@playwright\/.+|selenium-webdriver|webdriverio|nightmare|phantomjs(?:-prebuilt)?|cheerio|jsdom|happy-dom|linkedom|htmlparser2|node-html-parser|parse5|@mozilla\/readability|crawlee|@crawlee\/.+|apify|x-ray|osmosis|simplecrawler|supercrawler|website-scraper|scrape-it|got-scraping|robots-parser)$/i;

const HTTP_CLIENT = new Set([
  'axios',
  'got',
  'undici',
  'node-fetch',
  'superagent',
  'request',
  'needle',
  'ky',
]);

/** Files that may call out over HTTP, each reviewed. */
const OUTBOUND_ALLOWED: readonly string[] = [
  // The seed drives this application's own API, served in its own process. Its
  // client refuses any address but loopback, so it reaches nobody else.
  'apps/api/src/infrastructure/database/seeds/seed-client.ts',
];

function lockedPackages(): string[] {
  const names = new Set<string>();
  for (const match of fileAt('pnpm-lock.yaml').text.matchAll(
    /^ {2}'?(@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?)@[0-9]/gm,
  )) {
    names.add(match[1]!);
  }
  return [...names];
}

describe('PRT-031: no capability to scrape, copy or republish another party’s data', () => {
  it.each([
    'puppeteer',
    'playwright',
    '@playwright/test',
    'cheerio',
    'jsdom',
    'crawlee',
    'htmlparser2',
  ])('recognises the package %s', (name) => {
    expect(SCRAPING_PACKAGE.test(name)).toBe(true);
  });

  it('installs no package that fetches, drives or parses other sites, directly or transitively', () => {
    const installed = lockedPackages();
    expect(installed.length).toBeGreaterThan(200);
    expect(installed.filter((name) => SCRAPING_PACKAGE.test(name))).toEqual([]);
  });

  it('calls out over HTTP from nowhere in the API', () => {
    const calls: string[] = [];
    for (const { where, text } of filesUnder('apps/api/src', '.ts')) {
      if (where.endsWith('.spec.ts') || OUTBOUND_ALLOWED.includes(where)) continue;
      const file = ts.createSourceFile(where, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node): void => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          (HTTP_CLIENT.has(node.moduleSpecifier.text) ||
            /^(node:)?https?$/.test(node.moduleSpecifier.text))
        ) {
          calls.push(`${where}: import ${node.moduleSpecifier.text}`);
        }
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'fetch'
        ) {
          calls.push(`${where}: fetch()`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
    }
    expect(calls).toEqual([]);
  });
});
