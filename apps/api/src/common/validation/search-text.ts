import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** What a person types to find something: two characters at least, counted after trimming. */
export function IsSearchText(): PropertyDecorator {
  return applyDecorators(Transform(trim), IsString(), Length(2, 100));
}
