import { gunzipSync } from 'node:zlib';
import type { BreachedPasswordChecker } from '../domain/ports';
import { CORPUS_GZIP_BASE64 } from './breached-password-corpus.data';

/**
 * Checks a password against the bundled breach corpus, in memory and offline.
 *
 * Offline on purpose: a breach check that calls a third party puts a network
 * dependency, and the first five characters of a password's hash, on the
 * sign-up path. A remote range-query adapter can sit behind the same port
 * later if the corpus proves too small.
 */
export class CorpusBreachedPasswordChecker implements BreachedPasswordChecker {
  private readonly corpus: ReadonlySet<string>;

  constructor(encodedCorpus: string = CORPUS_GZIP_BASE64) {
    const text = gunzipSync(Buffer.from(encodedCorpus, 'base64')).toString('utf8');
    this.corpus = new Set(text.split('\n'));
  }

  get size(): number {
    return this.corpus.size;
  }

  isBreached(password: string): boolean {
    return this.corpus.has(password.normalize('NFKC').toLowerCase());
  }
}
