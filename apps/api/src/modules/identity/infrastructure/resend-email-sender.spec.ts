import { Logger } from '@nestjs/common';
import type { EmailMessage } from '../domain/ports';
import { MailProviderError, ResendEmailSender, type ResendSettings } from './resend-email-sender';

/**
 * Against a deterministic fake of Resend's HTTP API. This proves the request
 * the adapter builds and how it treats each answer; it is not evidence that
 * Resend delivers. That was proven by sending real mail on staging
 * (docs/operations/deployment.md).
 */

const KEY = 'fake-resend-key-for-tests';
const ADDRESS = 'guest@example.com';

const SETTINGS: ResendSettings = {
  apiKey: KEY,
  from: 'Bookings <no-reply@mail.example.com>',
  apiUrl: 'https://resend.test/',
  timeoutMs: 1000,
};

const MESSAGE: EmailMessage = {
  to: ADDRESS,
  userId: 'user-1',
  template: 'security_notice.password_reset',
  subject: 'Your password was reset',
  text: 'Hello,\n\nhttps://app.example.com/password-reset/confirm#token=one-time-token',
  html: '<p>Hello,</p>',
  idempotencyKey: 'outbox-event-1',
};

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeResend(answer: () => Promise<Response>): {
  calls: Call[];
  fetchImpl: typeof fetch;
} {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} });
    return answer();
  };
  return { calls, fetchImpl };
}

function json(status: number, body: unknown): () => Promise<Response> {
  return () =>
    Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
}

/** The error a send failed with; fails the test if it did not fail. */
async function failureOf(sending: Promise<void>): Promise<Error> {
  try {
    await sending;
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
  }
  throw new Error('expected the send to fail with an Error');
}

function headersOf(call: Call): Headers {
  return new Headers(call.init.headers);
}

describe('ResendEmailSender', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends one POST to /emails, with the key, the idempotency key, both parts and the sender', async () => {
    const resend = fakeResend(json(200, { id: 'resend-message-1' }));

    await new ResendEmailSender(SETTINGS, resend.fetchImpl).send(MESSAGE);

    expect(resend.calls).toHaveLength(1);
    const [call] = resend.calls;
    expect(call!.url).toBe('https://resend.test/emails');
    expect(call!.init.method).toBe('POST');
    expect(headersOf(call!).get('authorization')).toBe(`Bearer ${KEY}`);
    expect(headersOf(call!).get('idempotency-key')).toBe('outbox-event-1');
    expect(headersOf(call!).get('content-type')).toBe('application/json');
    expect(JSON.parse(call!.init.body as string)).toEqual({
      from: SETTINGS.from,
      to: [ADDRESS],
      subject: MESSAGE.subject,
      html: MESSAGE.html,
      text: MESSAGE.text,
      // Resend's tag values take letters, digits, underscores and dashes only.
      tags: [{ name: 'template', value: 'security_notice_password_reset' }],
    });
  });

  it('logs the template, the account and Resend’s id, never the address, the key or the body', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const resend = fakeResend(json(200, { id: 'resend-message-1' }));

    await new ResendEmailSender(SETTINGS, resend.fetchImpl).send(MESSAGE);

    const logged = log.mock.calls.map((args) => String(args[0])).join('\n');
    expect(logged).toBe('sent security_notice.password_reset to user user-1 as resend-message-1');
    for (const secret of [ADDRESS, KEY, 'one-time-token', MESSAGE.subject]) {
      expect(logged).not.toContain(secret);
    }
  });

  it('throws on a refusal, naming the status and Resend’s code, never its message, the address or the key', async () => {
    const resend = fakeResend(
      json(422, {
        statusCode: 422,
        name: 'validation_error',
        message: `Invalid \`to\` field: ${ADDRESS}`,
      }),
    );

    const sent = new ResendEmailSender(SETTINGS, resend.fetchImpl).send(MESSAGE);

    await expect(sent).rejects.toBeInstanceOf(MailProviderError);
    const error = await failureOf(sent);
    expect(error.message).toBe(
      'Resend refused security_notice.password_reset with 422 validation_error',
    );
    expect(error.message).not.toContain(ADDRESS);
    expect(error.message).not.toContain(KEY);
  });

  it('throws on a server error with no readable body, so the relay retries', async () => {
    const resend = fakeResend(() =>
      Promise.resolve(new Response('upstream unavailable', { status: 503 })),
    );

    await expect(new ResendEmailSender(SETTINGS, resend.fetchImpl).send(MESSAGE)).rejects.toThrow(
      'Resend refused security_notice.password_reset with 503',
    );
  });

  it('throws when Resend cannot be reached, without the address', async () => {
    const resend = fakeResend(() => Promise.reject(new TypeError(`fetch failed for ${ADDRESS}`)));

    const error = await failureOf(new ResendEmailSender(SETTINGS, resend.fetchImpl).send(MESSAGE));

    expect(error).toBeInstanceOf(MailProviderError);
    expect(error.message).toBe(
      'Resend could not be reached for security_notice.password_reset (TypeError)',
    );
  });

  it('gives up after its timeout rather than stalling the relay', async () => {
    const resend = fakeResend(() => new Promise<Response>(() => undefined));
    const fetchImpl: typeof fetch = (input, init) =>
      new Promise((_resolve, reject) => {
        void resend.fetchImpl(input, init);
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
      });

    const error = await failureOf(
      new ResendEmailSender({ ...SETTINGS, timeoutMs: 20 }, fetchImpl).send(MESSAGE),
    );

    expect(error).toBeInstanceOf(MailProviderError);
    expect(error.message).toContain('could not be reached');
    expect(error.message).toContain('TimeoutError');
  });
});
