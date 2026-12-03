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
 *     of an entity registry array. That covers `getRepository(Entity)`,
 *     `manager.find(Entity)`, `createQueryBuilder(Entity)`, `.from(Entity)`,
 *     joins, `@InjectRepository(Entity)`, `forFeature([Entity])` and
 *     `new Entity()`, with no list of methods to keep up to date. Using the
 *     class as a type is fine: a type cannot reach a row.
 *  2. The same class under another name, which would hide it from (1): an
 *     import, re-export or destructuring that renames it, or the class read
 *     off a namespace or module object (`entities.OrganizationEntity`).
 *  3. An entity registry (`ENTITIES`, `*_ENTITIES`) used for anything but
 *     registration: spread into an entity list, passed as the data source's
 *     `entities`, or re-exported under its own name. So no entity is read
 *     back out of one (`ORGANIZATIONS_ENTITIES[0]`), and none is renamed.
 *  4. A string naming an organization-owned entity, its repository token or
 *     its table, which is how TypeORM and Nest are otherwise asked for the
 *     same repository. Entity names and tokens are refused even inside a
 *     decorator (`@InjectRepository('OrganizationEntity')`). A table name in
 *     a decorator is a route path or a tag and names no row, unless the
 *     decorator maps tables (5).
 *  5. A second mapping of an organization-owned table: a class other than the
 *     listed entity that `@Entity` maps to it, by name or by TypeORM's default
 *     snake_case naming; a `@ViewEntity` named for it or whose SQL reads it;
 *     a `@JoinTable` naming it.
 *  6. A literal SQL string passed to `.query()` that names an
 *     organization-owned table.
 *  7. The query runner, by any route: `createQueryRunner()` or `.queryRunner`.
 *
 * There are no exceptions to configure, and none can be made inline:
 * `test/unit/tenant-scoped-access-rule.spec.ts` fails on any `eslint-disable`
 * directive in application code that names this rule or names no rule, and on
 * any application file the configuration leaves without it. What it cannot
 * see, and ADR-0008 accepts as residue until row-level security is decided
 * before phase 8, is SQL and names assembled at runtime from parts.
 *
 * The list of organization-owned entities lives beside this file, in
 * `organization-owned-entities.json`.
 */

const ENTITY_NAMES = new Set(ownership.entities.map((entry) => entry.entity));
const TABLE_NAMES = new Set(ownership.entities.map((entry) => entry.table));
const ENTITY_FOR_TABLE = new Map(ownership.entities.map((entry) => [entry.table, entry.entity]));
/** Nest's injection token for a TypeORM repository, `getRepositoryToken(Entity)`. */
const TOKEN_NAMES = new Set([...ENTITY_NAMES].map((name) => `${name}Repository`));
/** Entity registries: `ENTITIES` and each module's `*_ENTITIES`. */
const REGISTRY = /(?:^|_)ENTITIES$/;

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TABLE_IN_SQL = new RegExp(
  `(?<![A-Za-z0-9_."])"?(${[...TABLE_NAMES].map(escape).join('|')})"?(?![A-Za-z0-9_])`,
  'i',
);

const isGuardedName = (name) => ENTITY_NAMES.has(name) || REGISTRY.test(name);

/** TypeORM's default table name for a class (`DefaultNamingStrategy.tableName`). */
function snakeCase(name) {
  return name
    .replaceAll(/([A-Z])([A-Z])([a-z])/g, '$1_$2$3')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

function nameOf(node) {
  if (node?.type === 'Identifier') {
    return node.name;
  }
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  return null;
}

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
function isRepositoryTarget(node) {
  const parent = node.parent;
  return (
    parent?.type === 'NewExpression' &&
    parent.callee.type === 'Identifier' &&
    parent.callee.name === 'TenantScopedRepository' &&
    parent.arguments[0] === node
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
    REGISTRY.test(holder.id.name)
  );
}

/** `export { Name }` under its own name. A renaming export is refused on its own. */
function isPlainExport(node) {
  const parent = node.parent;
  return parent?.type === 'ExportSpecifier' && nameOf(parent.exported) === nameOf(parent.local);
}

/** A registry doing its job: `[...REGISTRY]`, or `{ entities: REGISTRY }` for the data source. */
function isRegistration(node) {
  const parent = node.parent;
  if (parent?.type === 'SpreadElement') {
    return parent.parent?.type === 'ArrayExpression';
  }
  return (
    parent?.type === 'Property' &&
    parent.value === node &&
    !parent.computed &&
    nameOf(parent.key) === 'entities'
  );
}

function enclosingDecorator(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === 'Decorator') {
      return current;
    }
    if (current.type.endsWith('Statement') || current.type === 'Program') {
      return null;
    }
  }
  return null;
}

function decoratorName(decorator) {
  const expression = decorator.expression;
  const callee = expression.type === 'CallExpression' ? expression.callee : expression;
  if (callee.type === 'Identifier') {
    return callee.name;
  }
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier'
  ) {
    return callee.property.name;
  }
  return null;
}

/** A string literal, or a template literal with no expressions. */
function staticText(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? null;
  }
  return null;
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

/** The table a class decorator names: `@Entity('t')` or `@Entity({ name: 't' })`. */
function declaredTable(decorator) {
  const expression = decorator.expression;
  if (expression.type !== 'CallExpression') {
    return null;
  }
  const [first] = expression.arguments;
  const direct = staticText(first);
  if (direct !== null) {
    return direct;
  }
  if (first?.type === 'ObjectExpression') {
    for (const property of first.properties) {
      if (property.type === 'Property' && !property.computed && nameOf(property.key) === 'name') {
        return staticText(property.value);
      }
    }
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
      renamed:
        '{{name}} keeps its own name: renamed, or read off another object, this rule could not follow it to a TypeORM repository (ADR-0008).',
      registry:
        '{{name}} registers entities with the data source. Spread it into an entity list; never read an entity back out of it (ADR-0008).',
      name: "'{{name}}' names an organization-owned table, entity or repository: reach it through a TenantScopedRepository (ADR-0008).",
      mapping:
        "'{{name}}' is organization-owned: only {{entity}} maps it, and only a TenantScopedRepository reads it (ADR-0008).",
      sql: 'Raw SQL against organization-owned table {{name}} bypasses the tenant scope. Use its TenantScopedRepository (ADR-0008).',
      queryRunner:
        'The query runner reaches any table unscoped. It is for migrations only (ADR-0008).',
    },
  },

  create(context) {
    function checkString(node, text) {
      if (ENTITY_NAMES.has(text) || TOKEN_NAMES.has(text)) {
        context.report({ node, messageId: 'name', data: { name: text } });
        return;
      }
      const decorator = enclosingDecorator(node);
      if (TABLE_NAMES.has(text)) {
        if (decorator === null) {
          context.report({ node, messageId: 'name', data: { name: text } });
        } else if (decoratorName(decorator) === 'JoinTable') {
          context.report({
            node,
            messageId: 'mapping',
            data: { name: text, entity: ENTITY_FOR_TABLE.get(text) },
          });
        }
        // `@Entity` and `@ViewEntity` are judged with their class. Any other
        // decorator holding a table name is a route path or a tag.
        return;
      }
      checkViewSql(node, text, decorator);
    }

    function checkViewSql(node, text, decorator) {
      if (decorator === null || decoratorName(decorator) !== 'ViewEntity') {
        return;
      }
      const match = TABLE_IN_SQL.exec(text);
      if (match) {
        context.report({ node, messageId: 'sql', data: { name: match[1] } });
      }
    }

    function checkClassMapping(node) {
      for (const decorator of node.decorators ?? []) {
        const kind = decoratorName(decorator);
        if (kind !== 'Entity' && kind !== 'ViewEntity') {
          continue;
        }
        const table = declaredTable(decorator) ?? (node.id ? snakeCase(node.id.name) : null);
        if (table === null || !TABLE_NAMES.has(table)) {
          continue;
        }
        const entity = ENTITY_FOR_TABLE.get(table);
        if (kind === 'Entity' && node.id?.name === entity) {
          continue;
        }
        context.report({ node: decorator, messageId: 'mapping', data: { name: table, entity } });
      }
    }

    return {
      'Program:exit'() {
        for (const scope of context.sourceCode.scopeManager.scopes) {
          for (const variable of scope.variables) {
            const entity = ENTITY_NAMES.has(variable.name);
            const registry = REGISTRY.test(variable.name);
            if (!entity && !registry) {
              continue;
            }
            for (const reference of variable.references) {
              // typescript-eslint's scope manager separates the two; a type
              // reference cannot reach a row.
              if (reference.isValueReference === false) {
                continue;
              }
              const identifier = reference.identifier;
              if (registry) {
                if (reference.init || isRegistration(identifier) || isPlainExport(identifier)) {
                  continue;
                }
                context.report({
                  node: identifier,
                  messageId: 'registry',
                  data: { name: variable.name },
                });
                continue;
              }
              if (
                isRepositoryTarget(identifier) ||
                isRegistryElement(identifier) ||
                isPlainExport(identifier)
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

      ImportSpecifier(node) {
        if (node.importKind === 'type' || node.parent?.importKind === 'type') {
          return;
        }
        const imported = nameOf(node.imported);
        if (imported !== null && isGuardedName(imported) && node.local.name !== imported) {
          context.report({ node, messageId: 'renamed', data: { name: imported } });
        }
      },

      ExportSpecifier(node) {
        if (node.exportKind === 'type' || node.parent?.exportKind === 'type') {
          return;
        }
        const local = nameOf(node.local);
        if (local !== null && isGuardedName(local) && nameOf(node.exported) !== local) {
          context.report({ node, messageId: 'renamed', data: { name: local } });
        }
      },

      Property(node) {
        if (node.parent?.type !== 'ObjectPattern' || node.computed) {
          return;
        }
        const key = nameOf(node.key);
        if (key === null || !isGuardedName(key)) {
          return;
        }
        const target = node.value.type === 'AssignmentPattern' ? node.value.left : node.value;
        if (target.type !== 'Identifier' || target.name !== key) {
          context.report({ node, messageId: 'renamed', data: { name: key } });
        }
      },

      ClassDeclaration: checkClassMapping,
      ClassExpression: checkClassMapping,

      Literal(node) {
        if (typeof node.value === 'string') {
          checkString(node, node.value);
        }
      },

      TemplateLiteral(node) {
        const text = staticText(node);
        if (text !== null) {
          checkString(node, text);
        } else {
          checkViewSql(node, sqlText(node), enclosingDecorator(node));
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
        if (node.computed || node.property.type !== 'Identifier') {
          return;
        }
        const name = node.property.name;
        if (name === 'queryRunner') {
          context.report({ node, messageId: 'queryRunner' });
          return;
        }
        if (ENTITY_NAMES.has(name) && !isRepositoryTarget(node)) {
          context.report({ node: node.property, messageId: 'renamed', data: { name } });
          return;
        }
        if (REGISTRY.test(name) && !isRegistration(node)) {
          context.report({ node: node.property, messageId: 'registry', data: { name } });
        }
      },
    };
  },
};

export default rule;
export { ownership };
