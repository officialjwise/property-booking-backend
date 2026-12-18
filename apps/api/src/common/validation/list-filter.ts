import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional } from 'class-validator';

/**
 * `status=requested,confirmed` and `status=requested&status=confirmed` both
 * become `['requested', 'confirmed']`. Blanks and repeats are dropped, and a
 * filter left empty (`status=`) is no filter, as a form with nothing ticked
 * sends it.
 */
const commaList = ({ value }: { value: unknown }): unknown => {
  const parts = (Array.isArray(value) ? (value as unknown[]) : [value]).flatMap((part) =>
    typeof part === 'string' ? part.split(',').map((piece) => piece.trim()) : [part],
  );
  const kept = [...new Set(parts.filter((part) => part !== ''))];
  return kept.length === 0 ? undefined : kept;
};

/** A filter that takes any of several values of one enum: optional, each value checked. */
export function ListFilter(
  values: readonly string[],
  options: { readonly description?: string; readonly example: string },
): PropertyDecorator {
  const any = `Comma-separated, any of: ${values.join(', ')}.`;
  return applyDecorators(
    ApiPropertyOptional({
      enum: [...values],
      isArray: true,
      example: options.example,
      description: options.description === undefined ? any : `${options.description} ${any}`,
    }),
    IsOptional(),
    Transform(commaList),
    IsArray(),
    ArrayMaxSize(values.length),
    IsIn([...values], { each: true }),
  );
}

/** A list's `sort`: optional, one of the orders it offers, the first by default. */
export function ListSort(values: readonly string[], description: string): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({ enum: [...values], default: values[0], description }),
    IsOptional(),
    IsIn([...values]),
  );
}
