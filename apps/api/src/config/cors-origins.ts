/**
 * `CORS_ORIGINS` entries: an exact origin, or a pattern for a family of
 * preview deployments, such as `https://abode-*-team.vercel.app`.
 *
 * The API answers a trusted origin with `Access-Control-Allow-Credentials:
 * true`, so a pattern trusts every origin it matches as much as the frontend
 * itself. A pattern is therefore held to the narrowest form that serves a
 * preview URL:
 *
 * - `https` only;
 * - `*` only in the leftmost host label, standing for one or more letters,
 *   digits or dashes, never a dot, so it cannot reach into another domain;
 * - that label keeps some fixed text beside the `*` (`abode-*`), unless at
 *   least three labels follow it (`*.preview.example.com`), so `*.vercel.app`
 *   and `*.com` are refused;
 * - no path, query or fragment, as in any origin.
 *
 * What the pattern still trusts is a judgement about who can create names it
 * matches. Under a shared host such as `vercel.app`, anyone can name a
 * project; docs/operations/deployment.md says what that means for the pattern
 * the frontend engineer supplies.
 */
export type CorsOrigin = string | RegExp;

const LABEL_PART = '[a-z0-9-]+';

export class CorsOriginError extends Error {
  override readonly name = 'CorsOriginError';
}

/** An exact origin is returned as it is; a pattern is compiled, anchored. */
export function parseCorsOrigin(entry: string): CorsOrigin {
  if (!entry.includes('*')) {
    return entry;
  }
  const match = /^https:\/\/([^/?#:]+)(:\d+)?$/.exec(entry);
  if (!match) {
    throw new CorsOriginError(
      `CORS_ORIGINS pattern "${entry}" must be https://host[:port], with * only in the host`,
    );
  }
  const host = match[1]!.toLowerCase();
  const port = match[2] ?? '';
  const [first, ...rest] = host.split('.');
  if (rest.some((label) => label.includes('*'))) {
    throw new CorsOriginError(
      `CORS_ORIGINS pattern "${entry}" may use * in the leftmost host label only`,
    );
  }
  if (!first || rest.length < 2) {
    throw new CorsOriginError(`CORS_ORIGINS pattern "${entry}" needs a full domain after the *`);
  }
  if (first.replace(/\*/g, '') === '' && rest.length < 3) {
    throw new CorsOriginError(
      `CORS_ORIGINS pattern "${entry}" would trust every site under ${rest.join('.')}; fix part of the label beside the *`,
    );
  }
  if (!/^[a-z0-9*-]+$/.test(first) || rest.some((label) => !/^[a-z0-9-]+$/.test(label))) {
    throw new CorsOriginError(`CORS_ORIGINS pattern "${entry}" has a character no host name has`);
  }
  const label = first.split('*').map(escapeRegExp).join(LABEL_PART);
  const domain = rest.map(escapeRegExp).join('\\.');
  return new RegExp(`^https://${label}\\.${domain}${escapeRegExp(port)}$`);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether a browser's `Origin` is one `CORS_ORIGINS` trusts, exactly or by pattern. */
export function isTrustedOrigin(origin: string, trusted: readonly CorsOrigin[]): boolean {
  return trusted.some((allowed) =>
    typeof allowed === 'string' ? allowed === origin : allowed.test(origin),
  );
}
