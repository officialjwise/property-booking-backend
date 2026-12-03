import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import tenantScopedAccess from './eslint-rules/tenant-scoped-access.mjs';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/*.mjs',
      '**/*.js',
      'docs/**',
      'postman/**',
      // Local runtime output, never committed: ignored by git and prettier too.
      '**/.local/**',
      '**/vitest.*.mts',
      'postman/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      /* Bugs that actually bite in a Nest + TypeORM service. */
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/require-await': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'off',

      /* `any` is how type safety quietly dies. Explicit escapes only. */
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',

      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],

      /* Money and dates are never floats or ad-hoc strings. See
         docs/engineering/coding-standards.md. */
      'no-restricted-globals': [
        'error',
        { name: 'parseFloat', message: 'Money is integer minor units. Use the Money helpers.' },
      ],

      /* Module boundaries. A module is reachable only through its public
         barrel, so internals stay internal and the monolith stays modular. */
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/modules/*/**', '!@/modules/*/public'],
              message:
                'Import another module only through its public barrel: @/modules/<name>/public',
            },
            {
              group: ['../../modules/*', '../../../modules/*'],
              message: 'Use the @/modules/<name>/public alias, not a relative path across modules.',
            },
          ],
        },
      ],

      'no-console': ['error', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      curly: ['error', 'all'],
    },
  },
  {
    /* ADR-0008: organization-owned tables only through TenantScopedRepository.
       No exceptions in application code. Migrations define the tables, and
       tests build fixtures and assert on rows directly. The entity list lives
       beside the rule, in eslint-rules/organization-owned-entities.json. */
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/**/migrations/**', 'apps/api/src/**/*.spec.ts'],
    plugins: { pmtp: { rules: { 'tenant-scoped-access': tenantScopedAccess } } },
    rules: { 'pmtp/tenant-scoped-access': 'error' },
  },
  {
    /* A module's own public barrel re-exports its internals by design. */
    files: ['**/modules/*/public.ts', '**/modules/*/index.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    /* Tests reach into internals, build fixtures and assert on loose shapes. */
    files: ['**/*.spec.ts', '**/*.e2e-spec.ts', '**/*.smoke-spec.ts', '**/test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      'no-restricted-imports': 'off',
    },
  },
  {
    /* Migrations are generated SQL wrapped in a class. */
    files: ['**/migrations/*.ts'],
    rules: { '@typescript-eslint/no-unsafe-argument': 'off' },
  },
  prettier,
);
