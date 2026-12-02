import type { PipeTransform } from '@nestjs/common';
import { validationFailed } from '../errors/app-error';

/**
 * A path parameter that must be one of a fixed set of values, answered with
 * the same `422 VALIDATION_FAILED` envelope as every other validation failure.
 */
export function enumParam<T extends string>(
  field: string,
  values: readonly T[],
): PipeTransform<string, T> {
  const allowed: readonly string[] = values;
  return {
    transform(value: string): T {
      if (allowed.includes(value)) {
        return value as T;
      }
      throw validationFailed([
        { field, rule: 'enum', message: `${field} must be one of: ${values.join(', ')}` },
      ]);
    },
  };
}
