import { readFileSync } from 'node:fs';

// Read rather than imported with an attribute, so the rule loads the same way
// under ESLint and under the test runner that proves it.
const ownership = JSON.parse(
  readFileSync(new URL('./organization-owned-entities.json', import.meta.url), 'utf8'),
);

/**
 * pmtp/tenant-scoped-access
 *
 * ADR-0008 put organization scoping in the data access layer, in
 * `TenantScopedRepository`, and accepted the bypass that leaves (reaching an
 * organization-owned table some other way) only on condition that lint closes
 * it. This rule is that condition. Outside migrations and tests it refuses:
 *
 *  1. An organization-owned entity class used as a value anywhere except as
 *     the target of `new TenantScopedRepository(Entity, ...)` or as an element
 *     of a `*_ENTITIES` registry array. That covers `getRepository(Entity)`,
 *     `manager.find(Entity)`, `createQueryBuilder(Entity)`, `.from(Entity)`,
 *     joins, `@InjectRepository(Entity)`, `forFeature([Entity])` and
 *     `new Entity()`, with no list of methods to keep up to date. Using the
 *     class as a type is fine: a type cannot reach a row.
 *  2. A string naming an organization-owned entity or table, which is how
 *     TypeORM is otherwise asked for the same repository or join.
 *  3. A literal SQL string passed to `.query()` that names an
 *     organization-owned table.
 *  4. The query runner, by any route: `createQueryRunner()` or `.queryRunner`.
 *
 * There are no exceptions to configure. What it cannot see, and ADR-0008
 * accepts as residue until row-level security is decided before phase 8, is
 * SQL assembled at runtime from parts.
 *
 * The list of organization-owned entities lives beside this file, in
 * `organization-owned-entities.json`.
 */

const ENTITY_NAMES = new Set(ownership.entities.map((entry) => entry.entity));
const TABLE_NAMES = new Set(ownership.entities.map((entry) => entry.table));
const NAMES = new Set([...ENTITY_NAMES, ...TABLE_NAMES]);

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TABLE_IN_SQL = new RegExp(
  `(?<![A-Za-z0-9_."])"?(${[...TABLE_NAMES].map(escape).join('|')})"?(?![A-Za-z0-9_])`,
  'i',
);

function unwrap(node) {
  let current = node;
  while (
    current.parent &&
    (current.parent.type === 'TSAsExpression' || current.parent.type === 'TSSatisfiesExpression')
  ) {
    current = current.parent;
  }
  return current;
}

/** `new TenantScopedRepository(Entity, ...)`: the sanctioned way in. */
function isRepositoryTarget(identifier) {
  const parent = identifier.parent;
  return (
    parent?.type === 'NewExpression' &&
    parent.callee.type === 'Identifier' &&
    parent.callee.name === 'TenantScopedRepository' &&
    parent.arguments[0] === identifier
  );
}

/** `const SOMETHING_ENTITIES = [Entity, ...]`: registration with the data source. */
function isRegistryElement(identifier) {
  const array = identifier.parent;
  if (array?.type !== 'ArrayExpression') {
    return false;
  }
  const holder = unwrap(array).parent;
  return (
    holder?.type === 'VariableDeclarator' &&
    holder.id.type === 'Identifier' &&
    /_ENTITIES$/.test(holder.id.name)
  );
}

function isExportSpecifier(identifier) {
  return identifier.parent?.type === 'ExportSpecifier';
}

/**
 * Inside a decorator: `@Entity({ name: 'organizations' })` declaring the
 * table, or `@Controller('organizations')` naming a route. Neither reaches a
 * row, and no decorator accepts a table name as a way to one.
 */
function isInsideDecorator(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'Decorator') {
      return true;
    }
    if (current.type.endsWith('Statement') || current.type === 'Program') {
      return false;
    }
  }
  return false;
}

function sqlText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral') {
    return node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(' ');
  }
  return null;
}

const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Organization-owned tables are reachable only through TenantScopedRepository (ADR-0008)',
    },
    schema: [],
    messages: {
      entity:
        '{{name}} is organization-owned: reach it through a TenantScopedRepository, never a TypeORM repository, query builder or instance (ADR-0008).',
      name: "'{{name}}' names an organization-owned table: reach it through a TenantScopedRepository (ADR-0008).",
      sql: 'Raw SQL against organization-owned table {{name}} bypasses the tenant scope. Use its TenantScopedRepository (ADR-0008).',
      queryRunner:
        'The query runner reaches any table unscoped. It is for migrations only (ADR-0008).',
    },
  },

  create(context) {
    return {
      'Program:exit'() {
        for (const scope of context.sourceCode.scopeManager.scopes) {
          for (const variable of scope.variables) {
            if (!ENTITY_NAMES.has(variable.name)) {
              continue;
            }
            for (const reference of variable.references) {
              // typescript-eslint's scope manager separates the two; a type
              // reference cannot reach a row.
              if (reference.isValueReference === false) {
                continue;
              }
              const identifier = reference.identifier;
              if (
                isRepositoryTarget(identifier) ||
                isRegistryElement(identifier) ||
                isExportSpecifier(identifier)
              ) {
                continue;
              }
              context.report({
                node: identifier,
                messageId: 'entity',
                data: { name: variable.name },
              });
            }
          }
        }
      },

      Literal(node) {
        if (typeof node.value === 'string' && NAMES.has(node.value) && !isInsideDecorator(node)) {
          context.report({ node, messageId: 'name', data: { name: node.value } });
        }
      },

      TemplateLiteral(node) {
        if (node.expressions.length === 0 && !isInsideDecorator(node)) {
          const text = sqlText(node);
          if (text !== null && NAMES.has(text)) {
            context.report({ node, messageId: 'name', data: { name: text } });
          }
        }
      },

      CallExpression(node) {
        const callee = node.callee;
        const method =
          callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
            ? callee.property.name
            : callee.type === 'Identifier'
              ? callee.name
              : null;
        if (method === 'createQueryRunner') {
          context.report({ node, messageId: 'queryRunner' });
          return;
        }
        if (method !== 'query') {
          return;
        }
        const text = sqlText(node.arguments[0]);
        const match = text === null ? null : TABLE_IN_SQL.exec(text);
        if (match) {
          context.report({ node: node.arguments[0], messageId: 'sql', data: { name: match[1] } });
        }
      },

      MemberExpression(node) {
        if (
          !node.computed &&
          node.property.type === 'Identifier' &&
          node.property.name === 'queryRunner'
        ) {
          context.report({ node, messageId: 'queryRunner' });
        }
      },
    };
  },
};

export default rule;
export { ownership };
