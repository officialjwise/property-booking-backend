import { randomUUID } from 'node:crypto';
import {
  API_BASE_PATH,
  type AuthTokensResponse,
  type MfaChallengeResponse,
  type CurrentUserResponse,
} from '@officialjwise/property-booking-contracts';
import { seedAuthenticatorCode, type SeedAccount } from '@/modules/identity/public';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** A signed-in account: the header its requests carry, and who it is. */
export interface SeedSession {
  readonly authorization: string;
  readonly userId: string;
  readonly email: string;
}

export interface SeedFile {
  readonly bytes: Buffer;
  readonly filename: string;
  readonly contentType: string;
}

interface RequestOptions {
  readonly as?: SeedSession;
  readonly body?: unknown;
  /** Sends a fresh `Idempotency-Key`, as a mutation with money or inventory effects requires. */
  readonly idempotent?: boolean;
}

/** A refused request, named by its method, path, status and error code; never its body. */
export class SeedRequestError extends Error {
  override readonly name = 'SeedRequestError';
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly code: string | null,
    detail: string,
  ) {
    super(`${method} ${path} answered ${status}${code ? ` ${code}` : ''}: ${detail}`);
  }
}

/**
 * The seed's way into the application: its public HTTP API, as the frontend
 * uses it. Nothing reaches a table behind a use-case's back, so every gate,
 * guard and authorization rule applies to the seeded world as it does to a
 * person's.
 */
export class SeedClient {
  private readonly origin: string;

  constructor(
    baseUrl: string,
    /** The clock authenticator codes are read from: the application's. */
    private readonly nowMs: () => number = Date.now,
  ) {
    // The seed talks to the copy of the application it serves itself, and to
    // nothing else: no other party's server is ever called (PRT-031).
    if (!LOOPBACK.has(new URL(baseUrl).hostname)) {
      throw new Error(`The seed calls only its own application on loopback, not ${baseUrl}`);
    }
    this.origin = baseUrl.replace(/\/+$/, '');
  }

  /** Signs in with the password, and with the authenticator when the account has one. */
  async signIn(account: SeedAccount): Promise<SeedSession> {
    const first = await this.send('POST', '/auth/sessions', {
      body: { email: account.email, password: account.password },
    });
    let tokens: AuthTokensResponse;
    if (first.status === 202) {
      if (account.authenticator === null) {
        throw new Error(`${account.email} was asked for a second factor it does not have`);
      }
      const challenge = first.body as MfaChallengeResponse;
      tokens = await this.post<AuthTokensResponse>('/auth/mfa-verifications', undefined, {
        challengeToken: challenge.challengeToken,
        code: seedAuthenticatorCode(account.authenticator.secret, Math.floor(this.nowMs() / 1_000)),
      });
    } else {
      tokens = first.body as AuthTokensResponse;
    }
    const authorization = `Bearer ${tokens.accessToken}`;
    const me = await this.get<CurrentUserResponse>('/me', { authorization, userId: '', email: '' });
    return { authorization, userId: me.id, email: account.email };
  }

  get<T>(path: string, as?: SeedSession): Promise<T> {
    return this.body<T>('GET', path, { as });
  }

  post<T>(
    path: string,
    as: SeedSession | undefined,
    body?: unknown,
    idempotent = false,
  ): Promise<T> {
    return this.body<T>('POST', path, { as, body, idempotent });
  }

  patch<T>(path: string, as: SeedSession, body: unknown): Promise<T> {
    return this.body<T>('PATCH', path, { as, body });
  }

  put<T>(path: string, as: SeedSession, body: unknown, idempotent = false): Promise<T> {
    return this.body<T>('PUT', path, { as, body, idempotent });
  }

  async delete(path: string, as: SeedSession): Promise<void> {
    await this.send('DELETE', path, { as });
  }

  /** Every item of a collection: a cursor-paginated page, or a short list some endpoints return whole. */
  async all<T>(path: string, as?: SeedSession): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const separator = path.includes('?') ? '&' : '?';
      const page: T[] | { items: T[]; pageInfo?: { nextCursor: string | null } } = await this.get(
        `${path}${separator}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        as,
      );
      if (Array.isArray(page)) {
        return page;
      }
      items.push(...page.items);
      cursor = page.pageInfo?.nextCursor ?? null;
    } while (cursor !== null);
    return items;
  }

  /** A multipart upload: `fields` and the file as `file`. `path` may be absolute (`/api/…`). */
  async upload<T>(
    path: string,
    as: SeedSession,
    file: SeedFile,
    fields: Readonly<Record<string, string>> = {},
  ): Promise<T> {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      form.append(name, value);
    }
    form.append(
      'file',
      new Blob([new Uint8Array(file.bytes)], { type: file.contentType }),
      file.filename,
    );
    const response = await fetch(this.url(path), {
      method: 'POST',
      headers: { Authorization: as.authorization },
      body: form,
    });
    return (await this.read('POST', path, response)).body as T;
  }

  private async body<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    return (await this.send(method, path, options)).body as T;
  }

  private async send(
    method: string,
    path: string,
    options: RequestOptions,
  ): Promise<{ status: number; body: unknown }> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.as) {
      headers.Authorization = options.as.authorization;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.idempotent) {
      headers['Idempotency-Key'] = `seed-${randomUUID()}`;
    }
    const response = await fetch(this.url(path), {
      method,
      headers,
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    });
    return this.read(method, path, response);
  }

  private async read(
    method: string,
    path: string,
    response: Response,
  ): Promise<{ status: number; body: unknown }> {
    const text = await response.text();
    const body: unknown = text.length > 0 ? JSON.parse(text) : undefined;
    if (!response.ok) {
      const error = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new SeedRequestError(
        method,
        path.replace(/\/media-uploads\/[^/?]+/, '/media-uploads/…'),
        response.status,
        error?.code ?? null,
        error?.message ?? response.statusText,
      );
    }
    return { status: response.status, body };
  }

  private url(path: string): string {
    return path.startsWith('/api/')
      ? `${this.origin}${path}`
      : `${this.origin}${API_BASE_PATH}${path}`;
  }
}
