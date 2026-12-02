import {
  In,
  type EntityManager,
  type EntityTarget,
  type FindOptionsOrder,
  type FindOptionsWhere,
  type ObjectLiteral,
  type QueryDeepPartialEntity,
  type SelectQueryBuilder,
} from 'typeorm';
import type { OrganizationScope } from '../domain/organization-scope';

export interface ScopedFindOptions<T extends ObjectLiteral> {
  readonly where?: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[];
  readonly order?: FindOptionsOrder<T>;
  readonly take?: number;
}

/**
 * Data access for an organization-owned table, with the tenant filter applied
 * here rather than remembered by each caller. ORG-006.
 *
 * Three rules make "a query cannot accidentally span tenants" true rather
 * than aspirational:
 *
 *  1. Every read, count and update takes an `OrganizationScope` and merges it
 *     into every branch of the `where`, including each branch of an OR.
 *  2. A caller may not filter on the organization column itself. Narrowing is
 *     done on the scope, so a typo cannot widen it.
 *  3. The query builder refuses `where()` and `orWhere()`, the two calls that
 *     can replace or escape the tenant predicate. `andWhere()` with
 *     `Brackets` expresses everything else.
 *
 * See ADR-0008 for why this lives in the repository layer rather than in
 * PostgreSQL row-level security.
 */
export class TenantScopedRepository<T extends ObjectLiteral> {
  constructor(
    private readonly target: EntityTarget<T>,
    private readonly organizationProperty = 'organizationId',
  ) {}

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
    });
  }

  async findOne(
    manager: EntityManager,
    scope: OrganizationScope,
    where: FindOptionsWhere<T> | readonly FindOptionsWhere<T>[],
  ): Promise<T | null> {
    const scoped = this.scopedWhere(scope, where);
    if (scoped === null) {
      return null;
    }
    return manager.getRepository(this.target).findOne({ where: scoped });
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

  /** Returns the number of rows changed, which is zero for anything out of scope. */
  async update(
    manager: EntityManager,
    scope: OrganizationScope,
    where: FindOptionsWhere<T>,
    patch: QueryDeepPartialEntity<T>,
  ): Promise<number> {
    const scoped = this.scopedWhere(scope, where);
    const [only] = scoped ?? [];
    if (only === undefined) {
      return 0;
    }
    if (Object.prototype.hasOwnProperty.call(patch, this.organizationProperty)) {
      throw new Error(
        'Moving a row between organizations is not an update; it needs its own use-case',
      );
    }
    const result = await manager.getRepository(this.target).update(only, patch);
    return result.affected ?? 0;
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
      builder.where(`${alias}.${this.organizationProperty} IN (:...pmtpScopeOrganizationIds)`, {
        pmtpScopeOrganizationIds: scope.organizationIds,
      });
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
    return branches.map((branch) => {
      if (Object.prototype.hasOwnProperty.call(branch, this.organizationProperty)) {
        throw new Error(
          'Filter on the organization through OrganizationScope.narrowTo(), not in the where clause',
        );
      }
      if (scope.isPlatformWide) {
        return branch;
      }
      // `organizationProperty` names a column of T: that is the constructor's
      // contract, which the compiler cannot check from a string.
      const scoped: FindOptionsWhere<T> = {
        ...branch,
        [this.organizationProperty]: In(scope.organizationIds),
      };
      return scoped;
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
