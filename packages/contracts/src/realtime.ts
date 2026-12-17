import type { IsoDateTime, Uuid } from './common/branded';
import type { ErrorCode } from './common/errors';
import type { ConversationMessageView, ConversationSide } from './leads';

/**
 * Live chat over WebSocket, at `/api/v1/realtime` (ADR-0011, MSG-004). The
 * protocol is written out in `docs/engineering/live-chat.md`.
 *
 * The socket delivers; it does not write. A message is sent with
 * `POST /conversations/{conversationId}/messages` and read back with
 * `GET /conversations/{conversationId}/messages?afterSequence=`, and the
 * socket only saves the client from asking. A client that loses it loses
 * nothing: every message has a sequence, and a gap says what to fetch.
 *
 * Every frame, in both directions, is one JSON object of these shapes. A
 * client ignores a `type` it does not know.
 */
export const REALTIME_PATH = '/api/v1/realtime';

/** What a client sends. `authenticate` is the first frame, within ten seconds. */
export type RealtimeClientFrame =
  | {
      /**
       * Also sent on an open socket, with the refreshed token of the same
       * account, to keep it open past the old token's expiry.
       */
      readonly type: 'authenticate';
      readonly accessToken: string;
    }
  | {
      /** The caller is writing. Send at most one every few seconds while they do. */
      readonly type: 'typing';
      readonly conversationId: Uuid;
    };

/** What the server sends. */
export type RealtimeServerFrame =
  | {
      /** The token was accepted. The socket closes at `expiresAt` unless a newer token follows. */
      readonly type: 'ready';
      readonly expiresAt: IsoDateTime;
    }
  | {
      /** A message, to each of its participants, its own author included. */
      readonly type: 'message';
      readonly message: ConversationMessageView;
    }
  | {
      /** Somebody else in the conversation is writing. Show it for about five seconds. */
      readonly type: 'typing';
      readonly conversationId: Uuid;
      readonly side: ConversationSide;
    }
  | {
      /** The server may have missed something: fetch each open conversation after its last sequence. */
      readonly type: 'resync';
    }
  | {
      /** The frame just sent was refused. The socket stays open. */
      readonly type: 'error';
      readonly code: ErrorCode;
    };

/** Why the server closed the socket. */
export const RealtimeCloseCode = {
  /** The token expired, or its session or account ended. Refresh, then reconnect. */
  Unauthenticated: 4401,
  /** No `authenticate` frame arrived in time. */
  AuthenticationTimeout: 4408,
  /** Too many sockets for one account, or too many frames from one socket. */
  TooMany: 4429,
  /** A frame that is not one of `RealtimeClientFrame`. */
  Malformed: 4400,
} as const;
export type RealtimeCloseCode = (typeof RealtimeCloseCode)[keyof typeof RealtimeCloseCode];
