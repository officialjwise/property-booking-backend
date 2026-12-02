import { ANONYMOUS, type Subject } from '../domain/subject';

/**
 * The subject travels on the request object under a symbol, so nothing that
 * merely spreads or serialises the request can copy it, and no client-supplied
 * property can collide with it.
 */
const SUBJECT = Symbol('pmtp.subject');

type SubjectCarrier = { [SUBJECT]?: Subject };

export function attachSubject(request: object, subject: Subject): void {
  (request as SubjectCarrier)[SUBJECT] = subject;
}

export function subjectFrom(request: object): Subject {
  return (request as SubjectCarrier)[SUBJECT] ?? ANONYMOUS;
}
