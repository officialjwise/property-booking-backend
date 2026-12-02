import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ErrorCode,
  PAGINATION_DEFAULT_LIMIT,
  PAGINATION_MAX_LIMIT,
  type CursorPage,
  type CursorPageQuery,
  type PageInfo,
} from '@officialjwise/property-booking-contracts';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { AppError } from '../errors/app-error';

/**
 * Keyset pagination over `(timestamp, id)`, newest first.
 *
 * The id is the tiebreaker that makes the order total: two rows created in
 * the same millisecond still have a stable relative order, so a page boundary
 * never repeats or drops one.
 */
export interface KeysetPosition {
  readonly at: Date;
  readonly id: string;
}

export class CursorPageQueryDto implements CursorPageQuery {
  @ApiPropertyOptional({
    description: 'Opaque. Pass back exactly the `pageInfo.nextCursor` of the previous page.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  @Matches(/^[A-Za-z0-9_-]+$/, { message: 'cursor is not a cursor this API issued' })
  cursor?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: PAGINATION_MAX_LIMIT,
    default: PAGINATION_DEFAULT_LIMIT,
    description: 'Values above the maximum are rejected, not clamped.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(PAGINATION_MAX_LIMIT)
  limit?: number;
}

/**
 * `pageInfo` of a collection response, described for OpenAPI. Named apart
 * from identity's identical `PageInfoDto`, which predates it, so neither
 * schema silently replaces the other in the generated document.
 */
export class CursorPageInfoDto implements PageInfo {
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Pass as `cursor` to get the next page. Null on the last page.',
  })
  nextCursor!: string | null;

  @ApiProperty()
  hasNextPage!: boolean;

  @ApiProperty({ example: PAGINATION_DEFAULT_LIMIT })
  limit!: number;
}

export function encodeCursor(position: KeysetPosition): string {
  return Buffer.from(JSON.stringify({ t: position.at.toISOString(), i: position.id })).toString(
    'base64url',
  );
}

/** Throws `VALIDATION_FAILED` for anything that is not a cursor this API issued. */
export function decodeCursor(cursor: string): KeysetPosition {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed === 'object' && parsed !== null && 't' in parsed && 'i' in parsed) {
      const { t, i } = parsed;
      const at = typeof t === 'string' ? new Date(t) : new Date(Number.NaN);
      if (typeof i === 'string' && !Number.isNaN(at.getTime())) {
        return { at, id: i };
      }
    }
  } catch {
    // fall through to the uniform rejection
  }
  throw invalidCursor();
}

/** The one answer to anything that is not a cursor this API issued. */
export function invalidCursor(): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, 'The request failed validation.', {
    details: [
      { field: 'cursor', rule: 'cursor', message: 'cursor is not a cursor this API issued' },
    ],
  });
}

/**
 * Builds a page from `limit + 1` rows fetched in order: the extra row only
 * says whether there is another page, and is not returned.
 */
export function toCursorPage<Row, Item>(
  rows: readonly Row[],
  limit: number,
  positionOf: (row: Row) => KeysetPosition,
  present: (row: Row) => Item,
): CursorPage<Item> {
  const hasNextPage = rows.length > limit;
  const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    items: pageRows.map(present),
    pageInfo: {
      nextCursor: hasNextPage && last !== undefined ? encodeCursor(positionOf(last)) : null,
      hasNextPage,
      limit,
    },
  };
}

export function pageLimit(query: CursorPageQuery): number {
  return query.limit ?? PAGINATION_DEFAULT_LIMIT;
}

/**
 * Applies a keyset page to a query builder: ordered by `(timeProperty, id)`,
 * newest first unless `ASC` is asked for, continuing after the cursor, with one row
 * more than the page so `toCursorPage` can tell whether another follows.
 * Adds its condition with `andWhere`, so a tenant-scoped builder keeps its
 * scope.
 */
export function keysetPage<T extends ObjectLiteral>(
  builder: SelectQueryBuilder<T>,
  alias: string,
  timeProperty: string,
  query: CursorPageQuery,
  direction: 'DESC' | 'ASC' = 'DESC',
): SelectQueryBuilder<T> {
  if (query.cursor !== undefined) {
    const position = decodeCursor(query.cursor);
    const after = direction === 'DESC' ? '<' : '>';
    builder.andWhere(
      `(${alias}.${timeProperty}, ${alias}.id) ${after} (:pmtpCursorAt, :pmtpCursorId)`,
      { pmtpCursorAt: position.at, pmtpCursorId: position.id },
    );
  }
  return builder
    .orderBy(`${alias}.${timeProperty}`, direction)
    .addOrderBy(`${alias}.id`, direction)
    .limit(pageLimit(query) + 1);
}
