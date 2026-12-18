import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import * as ts from 'typescript';

/**
 * ACC-024 asks for a CSRF defence on every state-changing route a cookie
 * authenticates. The `pmtp_refresh` cookie is the only cookie the API reads,
 * so the surface is the handlers that set or read it, and each of them must
 * carry `RefuseCrossSiteGuard`. This holds the surface to that as it grows.
 */
const SRC = resolve(__dirname, '../../src');
const CONTROLLER = join(SRC, 'modules/identity/api/auth.controller.ts');
const COOKIE_HELPERS = join(SRC, 'modules/identity/api/refresh-cookie.ts');

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

describe('the refresh cookie is read and set only behind the cross-site guard (ACC-024)', () => {
  it('reads no cookie anywhere but the refresh cookie helpers', () => {
    const readers = sources(SRC)
      .filter((path) => path !== COOKIE_HELPERS)
      .filter((path) =>
        /headers\.cookie|\.cookies\b|cookie-parser/.test(readFileSync(path, 'utf8')),
      )
      .map((path) => relative(SRC, path));
    expect(readers).toEqual([]);
  });

  it('sets or reads the refresh cookie only in the authentication controller', () => {
    const users = sources(SRC)
      .filter((path) => path !== COOKIE_HELPERS && path !== CONTROLLER)
      .filter((path) => /\b(sendTokens|presentedRefreshToken)\(/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(SRC, path));
    expect(users).toEqual([]);
  });

  it('guards every handler there that sets or reads it', () => {
    const source = ts.createSourceFile(
      CONTROLLER,
      readFileSync(CONTROLLER, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const handlers: { name: string; guarded: boolean }[] = [];
    source.forEachChild(function visit(node) {
      if (ts.isMethodDeclaration(node) && node.body && ts.isIdentifier(node.name)) {
        const body = node.body.getText(source);
        if (/\b(sendTokens|presentedRefreshToken)\(/.test(body)) {
          const decorators = (ts.getDecorators(node) ?? []).map((decorator) =>
            decorator.getText(source),
          );
          handlers.push({
            name: node.name.text,
            guarded: decorators.includes('@UseGuards(RefuseCrossSiteGuard)'),
          });
        }
      }
      node.forEachChild(visit);
    });

    expect(handlers).toEqual([
      { name: 'createSession', guarded: true },
      { name: 'verifySecondFactor', guarded: true },
      { name: 'rotateTokens', guarded: true },
    ]);
  });
});
