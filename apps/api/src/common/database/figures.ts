import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

/** The work waiting in a queue: how much, and since when. */
export interface WaitingFigures {
  readonly waiting: number;
  readonly oldestAt: Date | null;
}

/** How many rows have each value of `property`. A value no row has is absent. */
export async function countByValue<T extends ObjectLiteral>(
  builder: SelectQueryBuilder<T>,
  alias: string,
  property: string,
): Promise<ReadonlyMap<string, number>> {
  const rows = await builder
    .select(`${alias}.${property}`, 'value')
    .addSelect('count(*)::int', 'count')
    .groupBy(`${alias}.${property}`)
    .getRawMany<{ value: string; count: number }>();
  return new Map(rows.map((row) => [row.value, row.count]));
}

/** How many rows there are, and the earliest `timeProperty` among them. */
export async function waitingSince<T extends ObjectLiteral>(
  builder: SelectQueryBuilder<T>,
  alias: string,
  timeProperty: string,
): Promise<WaitingFigures> {
  const row = await builder
    .select('count(*)::int', 'waiting')
    .addSelect(`min(${alias}.${timeProperty})`, 'oldestAt')
    .getRawOne<WaitingFigures>();
  return { waiting: row?.waiting ?? 0, oldestAt: row?.oldestAt ?? null };
}
