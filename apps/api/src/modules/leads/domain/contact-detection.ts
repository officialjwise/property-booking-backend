/**
 * Finds contact details written into free text, including the forms people
 * use to slip them past a filter (LEAD-025): addresses with "at" and "dot"
 * spelled out, numbers broken up by spaces, dashes or dots, numbers written
 * as words or mixed with digits, and handles for messaging apps.
 *
 * A pure function: what to do with a finding (mask, warn, allow) is the
 * market's policy, applied by the caller.
 */

export const CONTACT_MASK = '[contact details removed]';

export interface ContactScan {
  readonly detected: boolean;
  /** The text with each finding replaced by `CONTACT_MASK`. */
  readonly masked: string;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** `name at domain dot com`, `name (at) domain [dot] com`, `name@domain dot com`. */
const SPELLED_EMAIL =
  /[A-Za-z0-9._%+-]+\s*(?:@|[([{]\s*at\s*[)\]}]|\s+at\s+)\s*[A-Za-z0-9-]+(?:\s*(?:\.|[([{]\s*dot\s*[)\]}]|\s+dot\s+)\s*(?:com|net|org|gh|ng|co|uk|io|info|biz|me|africa|edu|gov)\b)+/gi;

/** A messaging app named, then a handle or a link to one. */
const HANDLE =
  /\b(?:whats\s*app|whatsapp|wa\.me|telegram|t\.me|signal|viber|instagram|insta|ig|snapchat|snap|facebook|fb|tiktok|twitter|x\.com)\b\s*[:\-/@]?\s*@?[A-Za-z0-9._]{3,}/gi;

const NUMBER_WORDS: Readonly<Record<string, string>> = {
  zero: '0',
  oh: '0',
  o: '0',
  nil: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  double: '',
  triple: '',
};

/** Digits, number words and a leading plus, and what may join them in a written phone number. */
const TOKEN = /[A-Za-z]+|\d+|\+/g;
const JOINER = /^[\s\-–—.()/]*$/;

/** A phone number has at least this many digits; a price or a year has fewer. */
const PHONE_DIGITS = 9;
/** An international number written without its plus. */
const INTERNATIONAL_DIGITS = 11;

export function scanForContactDetails(text: string): ContactScan {
  const spans: Span[] = [
    ...matches(text, EMAIL),
    ...matches(text, SPELLED_EMAIL),
    ...matches(text, HANDLE),
    ...digitRuns(text),
  ];
  if (spans.length === 0) {
    return { detected: false, masked: text };
  }
  const merged = merge(spans);
  let masked = '';
  let cursor = 0;
  for (const span of merged) {
    masked += text.slice(cursor, span.start) + CONTACT_MASK;
    cursor = span.end;
  }
  masked += text.slice(cursor);
  return { detected: true, masked };
}

function matches(text: string, pattern: RegExp): Span[] {
  const found: Span[] = [];
  for (const match of text.matchAll(pattern)) {
    found.push({ start: match.index, end: match.index + match[0].length });
  }
  return found;
}

interface Run {
  start: number;
  end: number;
  digits: string;
  plus: boolean;
  spelled: boolean;
  repeat: number;
}

/**
 * Runs of digits and number words joined only by spaces, dashes, dots,
 * slashes and brackets: `024 412 3456`, `+233 24-412-3456`, `zero two four
 * four one two...`, `0 two 4 4-1-2 3456`. A run is a phone number when it
 * has a phone number's worth of digits and looks like one: it starts with a
 * 0 or a plus, is long enough to be international, or spells any digit out,
 * which nobody does except to get past a filter. So a date (`2026-06-01
 * 14:30`) or a price (`450,000,000`) is left alone.
 */
function digitRuns(text: string): Span[] {
  const runs: Span[] = [];
  let run: Run | null = null;
  let previousEnd = -1;

  const close = (): void => {
    if (run && run.digits.length >= PHONE_DIGITS) {
      const looksLikeAPhone =
        run.plus ||
        run.spelled ||
        run.digits.startsWith('0') ||
        run.digits.length >= INTERNATIONAL_DIGITS;
      if (looksLikeAPhone) {
        runs.push({ start: run.start, end: run.end });
      }
    }
    run = null;
  };

  for (const match of text.matchAll(TOKEN)) {
    const token = match[0];
    const lower = token.toLowerCase();
    const isDigits = /^\d+$/.test(token);
    const isPlus = token === '+';
    const word = lower in NUMBER_WORDS ? NUMBER_WORDS[lower]! : null;
    const joined = previousEnd >= 0 && JOINER.test(text.slice(previousEnd, match.index));
    previousEnd = match.index + token.length;
    if (!isDigits && !isPlus && word === null) {
      close();
      continue;
    }
    if (run !== null && !joined) {
      close();
    }
    if (run === null) {
      run = {
        start: match.index,
        end: previousEnd,
        digits: '',
        plus: false,
        spelled: false,
        repeat: 1,
      };
    }
    const current: Run = run;
    current.end = previousEnd;
    if (isPlus) {
      current.plus = current.digits.length === 0 || current.plus;
    } else if (isDigits) {
      current.digits += token.length === 1 ? token.repeat(current.repeat) : token;
      current.repeat = 1;
    } else if (lower === 'double') {
      current.repeat = 2;
      current.spelled = true;
    } else if (lower === 'triple') {
      current.repeat = 3;
      current.spelled = true;
    } else {
      current.digits += word!.repeat(current.repeat);
      current.repeat = 1;
      current.spelled = true;
    }
  }
  close();
  return runs;
}

function merge(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const merged: Span[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, span.end) };
    } else {
      merged.push(span);
    }
  }
  return merged;
}
