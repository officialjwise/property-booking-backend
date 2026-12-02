import { validationFailed } from '../errors/app-error';

/**
 * `422 VALIDATION_FAILED` unless exactly one of `fields` is present. For
 * request bodies offering alternatives, such as a code or a recovery code,
 * where sending neither or both is a malformed request rather than a wrong
 * answer, and must not be counted as one.
 */
export function requireExactlyOne<T extends object>(
  body: T,
  fields: ReadonlyArray<keyof T & string>,
): void {
  const present = fields.filter((field) => body[field] !== undefined);
  if (present.length !== 1) {
    throw validationFailed([
      {
        field: fields.join('|'),
        rule: 'exactlyOne',
        message: `Send exactly one of ${fields.join(', ')}.`,
      },
    ]);
  }
}
