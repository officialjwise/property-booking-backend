# ADR-0001: Modular monolith, not microservices

- **Status:** Accepted
- **Date:** 2026-12-02
- **Requirements:** CON-03, NFR-046

## Context

The platform spans identity, catalogue, search, leads, viewings, tracking, booking,
payments and partner distribution. That list reads like a service diagram, and the
instinct is to split it.

The booking path tells a different story. Confirming a booking writes an inventory
allocation, a booking row, an audit entry and an outbox event, and a database constraint
must refuse the write if the dates overlap an existing confirmed booking. The same
applies to payments: a posting, a booking state change and an audit entry commit
together or the ledger stops reconciling.

The team is small. The launch market is one.

## Options

**Microservices per bounded context.** Independent scaling and deployment. But the
inventory constraint becomes a distributed saga with compensating transactions, which is
precisely the pattern that produces overselling under concurrency. Operational cost is
paid immediately; the benefit arrives at a scale that does not yet exist.

**A single unstructured application.** Fast to start, and the boundaries erode within
months. By the time extracting a service is needed it is a rewrite.

**A modular monolith with enforced boundaries.** One deployable, hard internal
boundaries, transactions where correctness needs them.

## Decision

A modular monolith, deployed as one image running in an `api` or `worker` role.

- Each module exposes exactly one barrel, `src/modules/<name>/public.ts`. ESLint refuses
  any other cross-module import.
- Inside a module, dependencies point inward: `api` → `application` → `domain`, with
  `infrastructure` implementing ports declared in `domain`.
- Cross-module communication is a published interface or a domain event through the
  outbox, never a direct entity import or a join across boundaries.
- Asynchronous work runs in the worker role, same codebase, scaled separately.

## Consequences

**Good.** Multi-table transactions stay available where correctness depends on them. One
deployment, one log stream, one place to debug. Refactoring across a boundary is a
compile error rather than a production incident. Extraction later is a refactor, because
the seams already exist and are enforced.

**Bad.** The whole application scales as a unit. A memory leak in one module affects all.
Build and test times grow with the codebase. The discipline is cultural as much as
mechanical: the linter catches imports, not a use-case that quietly grows to do four
things.

**Revisit when** one module's load profile genuinely diverges, a team boundary forms
around a module, or the test suite becomes the bottleneck on delivery. The candidates for
extraction first are search and media processing, both read-heavy and transactionally
independent.
