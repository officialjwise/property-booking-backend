import {
  In,
  type DeepPartial,
  type EntityManager,
  type EntityTarget,
  type FindOptionsOrder,
  type FindOptionsWhere,
  type ObjectLiteral,
  type QueryDeepPartialEntity,
  type SelectQueryBuilder,
} from 'typeorm';
import type { OrganizationScope } from '../domain/organization-scope';

/**
 * Row locks a read may take, for a decision that must hold until commit.
 * `for_no_key_update` excludes other writers of the row but not a foreign
 * key's check against it, so a row another table references can be locked
 * without holding up an insert that cites it.
 */
export type ScopedLock = 'pessimistic_write' | 'pessimistic_read' | 'for_no_key_update';

export interface ScopedFindOptions<T extends ObjectLiteral> {
  readonly where?: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[];
  readonly order?: FindOptionsOrder<T>;
  readonly take?: number;
  readonly lock?: ScopedLock;
}

/**
 * Data access for an organization-owned table, with the tenant filter applied
 * here rather than remembered by each caller. ORG-006.
 *
 * Three rules make "a query cannot accidentally span tenants" true rather
 * than aspirational:
 *
 *  1. Every read, count, update, insert and delete takes an `OrganizationScope` and
 *     merges it into every branch of the `where`, including each branch of
 *     an OR.
 *  2. A caller may not filter on an organization column itself. Narrowing is
 *     done on the scope, so a typo cannot widen it.
 *  3. The query builder refuses `where()` and `orWhere()`, the two calls that
 *     can replace or escape the tenant predicate. `andWhere()` with
 *     `Brackets` expresses everything else.
 *
 * A row may belong to more than one organization: a mandate belongs both to
 * the owner that granted it and to the agency that holds it. Such a table
 * names every organization column, and a row is in scope when any of them is.
 *
 * This class and `new TenantScopedRepository(...)` are the only ways to reach
 * an organization-owned table; the `pmtp/tenant-scoped-access` lint rule
 * refuses everything else. See ADR-0008.
 */
export class TenantScopedRepository<T extends ObjectLiteral> {
  private readonly organizationProperties: readonly string[];

  constructor(
    private readonly target: EntityTarget<T>,
    organizationProperty: string | readonly string[] = 'organizationId',
  ) {
    this.organizationProperties =
      typeof organizationProperty === 'string' ? [organizationProperty] : [...organizationProperty];
    if (this.organizationProperties.length === 0) {
      throw new Error('A tenant-scoped table names at least one organization column');
    }
  }

  async find(
    manager: EntityManager,
    scope: OrganizationScope,
    options: ScopedFindOptions<T> = {},
  ): Promise<T[]> {
    const where = this.scopedWhere(scope, options.where);
    if (where === null) {
      return [];
    }
    return manager.getRepository(this.target).find({
      where,
      ...(options.order ? { order: options.order } : {}),
      ...(options.take !== undefined ? { take: options.take } : {}),
      ...(options.lock ? { lock: { mode: options.lock } } : {}),
    });
  }

  async findOne(
    manager: EntityManager,
    scope: OrganizationScope,
    where: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[],
    options: { readonly lock?: ScopedLock } = {},
  ): Promise<T | null> {
    const scoped = this.scopedWhere(scope, where);
    if (scoped === null) {
      return null;
    }
    return manager.getRepository(this.target).findOne({
      where: scoped,
      ...(options.lock ? { lock: { mode: options.lock } } : {}),
    });
  }

  async count(
    manager: EntityManager,
    scope: OrganizationScope,
    where?: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[],
  ): Promise<number> {
    const scoped = this.scopedWhere(scope, where);
    if (scoped === null) {
      return 0;
    }
    return manager.getRepository(this.target).count({ where: scoped });
  }

  /**
   * Returns the number of rows changed, which is zero for anything out of
   * scope. Several `where` branches are an OR, each kept inside the scope;
   * that is how a conditional update ("unclaimed, or claim lapsed") is said.
   */
  async update(
    manager: EntityManager,
    scope: OrganizationScope,
    where: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[],
    patch: QueryDeepPartialEntity<T>,
  ): Promise<number> {
    const scoped = this.scopedWhere(scope, where);
    if (scoped === null) {
      return 0;
    }
    for (const property of this.organizationProperties) {
      if (Object.prototype.hasOwnProperty.call(patch, property)) {
        throw new Error(
          'Moving a row between organizations is not an update; it needs its own use-case',
        );
      }
    }
    const result = await manager
      .getRepository(this.target)
      .update(scoped.length === 1 ? scoped[0]! : scoped, patch);
    return result.affected ?? 0;
  }

  /**
   * Removes rows inside the scope and returns how many went, zero for
   * anything out of it. Only for a table that is derived and rebuildable,
   * such as the search index: nothing that has carried a transaction is
   * deleted, and those tables refuse it with a trigger.
   */
  async delete(
    manager: EntityManager,
    scope: OrganizationScope,
    where: FindOptionsWhere<T>,
  ): Promise<number> {
    const scoped = this.scopedWhere(scope, where);
    if (scoped === null) {
      return 0;
    }
    let removed = 0;
    for (const branch of scoped) {
      const result = await manager.getRepository(this.target).delete(branch);
      removed += result.affected ?? 0;
    }
    return removed;
  }

  /**
   * Creates a row, which must belong to an organization in the scope: on a
   * table with several organization columns, to at least one of them. A row
   * for an organization outside the scope is a programming error, not a
   * denial, because the use-case should have authorized first.
   */
  async insert(
    manager: EntityManager,
    scope: OrganizationScope,
    values: DeepPartial<T>,
  ): Promise<T> {
    this.ensureOwnedInScope(scope, values);
    const repository = manager.getRepository(this.target);
    return repository.save(repository.create(values));
  }

  /**
   * Creates several rows in one statement, each held to what `insert` holds
   * one row to: it belongs to an organization inside the scope. All or none.
   */
  async insertMany(
    manager: EntityManager,
    scope: OrganizationScope,
    rows: readonly QueryDeepPartialEntity<T>[],
  ): Promise<void> {
    for (const values of rows) {
      this.ensureOwnedInScope(scope, values);
    }
    if (rows.length > 0) {
      await manager.getRepository(this.target).insert([...rows]);
    }
  }

  private ensureOwnedInScope(scope: OrganizationScope, values: object): void {
    const owners = this.organizationProperties
      .map((property) => (values as Record<string, unknown>)[property])
      .filter((value): value is string => typeof value === 'string');
    if (owners.length === 0 || !owners.some((organizationId) => scope.includes(organizationId))) {
      throw new Error('A row can only be created for an organization inside the scope');
    }
  }

  /**
   * A query builder already restricted to the scope. Add conditions with
   * `andWhere`; `where` and `orWhere` throw, because either would drop the
   * tenant predicate (`orWhere` binds looser than the scope's `AND`).
   */
  createQueryBuilder(
    manager: EntityManager,
    scope: OrganizationScope,
    alias: string,
  ): SelectQueryBuilder<T> {
    const builder = manager.getRepository(this.target).createQueryBuilder(alias);
    if (scope.isEmpty) {
      builder.where('1 = 0');
    } else if (!scope.isPlatformWide) {
      const predicate = this.organizationProperties
        .map((property) => `${alias}.${property} IN (:...pmtpScopeOrganizationIds)`)
        .join(' OR ');
      builder.where(`(${predicate})`, { pmtpScopeOrganizationIds: scope.organizationIds });
    }
    return guardTenantPredicate(builder);
  }

  private scopedWhere(
    scope: OrganizationScope,
    where: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[] | undefined,
  ): FindOptionsWhere<T>[] | null {
    if (scope.isEmpty) {
      return null;
    }
    const branches: readonly FindOptionsWhere<T>[] =
      where === undefined ? [{}] : isWhereArray(where) ? where : [where];
    // An OR of no branches matches nothing. TypeORM would read it as "no
    // filter at all", which is the opposite.
    if (branches.length === 0) {
      return null;
    }
    return branches.flatMap((branch) => {
      for (const property of this.organizationProperties) {
        if (Object.prototype.hasOwnProperty.call(branch, property)) {
          throw new Error(
            'Filter on the organization through OrganizationScope.narrowTo(), not in the where clause',
          );
        }
      }
      if (scope.isPlatformWide) {
        return [branch];
      }
      // One branch per organization column: the row is in scope when any of
      // them is. `property` names a column of T, which is the constructor's
      // contract and cannot be checked from a string.
      return this.organizationProperties.map((property): FindOptionsWhere<T> => ({
        ...branch,
        [property]: In(scope.organizationIds),
      }));
    });
  }
}

function isWhereArray<T extends ObjectLiteral>(
  where: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[],
): where is readonly FindOptionsWhere<T>[] {
  return Array.isArray(where);
}

const SCOPE_ESCAPING_METHODS = new Set<PropertyKey>(['where', 'orWhere']);

function guardTenantPredicate<B extends object>(builder: B): B {
  return new Proxy(builder, {
    get(target, property, receiver): unknown {
      if (SCOPE_ESCAPING_METHODS.has(property)) {
        return (): never => {
          throw new Error(
            `${String(property)}() would replace or escape the organization scope; use andWhere() with Brackets`,
          );
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
}
