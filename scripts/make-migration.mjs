#!/usr/bin/env node
/**
 * Scaffold an empty migration.
 *
 * Deliberately empty rather than generated from entity diffs. A generated
 * migration will not write a partial index, an exclusion constraint or a
 * raise-on-update trigger, and those are exactly the things this schema
 * depends on. Write the SQL, read every line, then register it.
 *
 *   pnpm make:migration AddBookingHolds
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = resolve(root, 'apps/api/src/infrastructure/database/migrations');

const rawName = process.argv[2];
if (!rawName || !/^[A-Z][A-Za-z0-9]+$/.test(rawName)) {
  process.stderr.write(
    'Usage: pnpm make:migration <PascalCaseName>\n  example: pnpm make:migration AddBookingHolds\n',
  );
  process.exit(1);
}

const timestamp = Date.now();
const className = `${rawName}${timestamp}`;
const fileName = `${timestamp}-${rawName}.ts`;
const filePath = resolve(migrationsDir, fileName);

const template = `import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * ${rawName}
 *
 * Satisfies: <requirement IDs from SRS-PMTP-001>
 *
 * Checklist before opening a pull request:
 *   - every foreign key indexed
 *   - every business rule that must always hold expressed as a constraint
 *   - \`down\` actually reverses \`up\`
 *   - runs on a fresh database and on a populated one
 *   - backward compatible with the deployed code, or staged across releases
 */
export class ${className} implements MigrationInterface {
  name = '${className}';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(\`
      -- SQL here
    \`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(\`
      -- reverse of up()
    \`);
  }
}
`;

if (existsSync(filePath)) {
  process.stderr.write(`${filePath} already exists.\n`);
  process.exit(1);
}

writeFileSync(filePath, template, 'utf8');

// Register it, because an unregistered migration never runs and the failure is
// silent until someone wonders why their table is missing.
const indexPath = resolve(migrationsDir, 'index.ts');
const index = readFileSync(indexPath, 'utf8');
const importLine = `import { ${className} } from './${timestamp}-${rawName}';`;

const updated = index
  .replace(/^(import .*\n)(?![\s\S]*^import )/m, `$1${importLine}\n`)
  .replace(/export const MIGRATIONS = \[([\s\S]*?)\];/, (_match, body) => {
    const entries = body
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean);
    entries.push(className);
    return `export const MIGRATIONS = [${entries.join(', ')}];`;
  });

writeFileSync(indexPath, updated, 'utf8');

process.stdout.write(
  `Created ${fileName}\nRegistered in migrations/index.ts\n\nWrite the SQL, then: pnpm db:fresh\n`,
);
