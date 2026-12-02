# ADR-0006: TypeScript 5.9 and CommonJS output

- **Status:** Accepted
- **Date:** 2026-12-02
- **Requirements:** CON-01

## Context

Two toolchain choices were open at the start, and both are the kind that are painful to
reverse once a few hundred files exist.

**TypeScript version.** 7.0.2 is the latest release. It is the native-port compiler and
is substantially faster.

**Module format.** NestJS 12 ships as ESM only: `@nestjs/common`, `@nestjs/core` and
`@nestjs/typeorm` all declare `"type": "module"` with no CommonJS entry point. That
appears to force the whole project to ESM.

## Investigation

TypeScript 7 was ruled out by its own ecosystem, not by preference:

- `ts-jest` declares `typescript: >=4.3 <7`.
- `typescript-eslint` 8 declares `typescript: >=4.8.4 <6.1.0`.

Both refuse TypeScript 7 today. NestJS dependency injection and TypeORM both read
`design:paramtypes`, so `emitDecoratorMetadata` is load-bearing for the entire DI graph,
and it is not a thing to adopt on an unverified compiler.

The module format question turned out to rest on a false premise. Node 22.12 and later
support `require()` of an ESM module synchronously. The project compiles to CommonJS and
loads the ESM-only NestJS packages without ceremony. This was verified rather than
assumed: the application boots and serves requests under `ts-node` in CommonJS mode.

Going ESM would have cost explicit `.js` extensions on every relative import, a path
alias rewriting step at build time, and a different dev runner, in exchange for nothing
the application needs.

## Decision

- **TypeScript 5.9.3**, pinned exactly rather than by range.
- **CommonJS output**, `module: commonjs`, `moduleResolution: node`.
- `experimentalDecorators` and `emitDecoratorMetadata` on, `useDefineForClassFields` off,
  which is what decorator-based property initialisation needs.
- Strict mode plus `noUncheckedIndexedAccess`, `noImplicitOverride`,
  `noImplicitReturns`, `noUnusedLocals` and `noUnusedParameters`.
- `exactOptionalPropertyTypes` left off: it fights TypeORM's optional columns and DTO
  transforms for little benefit here. Revisit if the friction turns out to be smaller
  than expected.
- Node 22 LTS, enforced by `engines` with `engine-strict`.

## Consequences

**Good.** Ordinary extensionless relative imports and working path aliases. One runner
for development, scripts and the TypeORM CLI. The ESM-only NestJS packages load without a
bundler or a loader hook. Decorator metadata works, which is non-negotiable.

**Bad.** Not on the faster compiler. The build is slower than it could be, and the
project is one version behind where the ecosystem is heading.

The test runner could not follow this decision: Jest's module registry cannot
`require()` ESM on Node 22, which is what pushed the suites to Vitest. See ADR-0007.

**Revisit TypeScript 7** when `typescript-eslint` and the chosen test transform both
support it and `emitDecoratorMetadata` is verified against NestJS and TypeORM. Expected
to be a configuration change, not a code change.

**Revisit ESM** at the next NestJS major, or if a dependency appears that cannot be
`require()`d. The cost is mechanical and well understood: extensions on relative imports
and an alias rewrite at build time.
