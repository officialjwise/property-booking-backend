import { invalidCursor } from '@/common/pagination/cursor';

/** A page position within one conversation: the sequence of the last message returned. */
export function encodeSequenceCursor(sequence: number): string {
  return Buffer.from(JSON.stringify({ s: sequence })).toString('base64url');
}

/** Throws `VALIDATION_FAILED` for anything that is not a cursor this API issued. */
export function decodeSequenceCursor(cursor: string): number {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      's' in parsed &&
      typeof parsed.s === 'number' &&
      Number.isInteger(parsed.s) &&
      parsed.s >= 1 &&
      parsed.s <= 2_147_483_647
    ) {
      return parsed.s;
    }
  } catch {
    // fall through to the uniform rejection
  }
  throw invalidCursor();
}
