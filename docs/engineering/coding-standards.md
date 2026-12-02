# Coding standards

Rules here are enforced by the compiler, the linter or a test wherever that is possible.
Anything left to judgement is written down with its reason, because a rule without a
reason gets dropped the first time it is inconvenient.

## Module structure

One deployable, hard internal boundaries.

```
src/modules/<name>/
  api/              controllers, DTOs, response mappers
  application/      use-cases, one class per operation
  domain/           entities, value objects, rules, port interfaces
  infrastructure/   TypeORM entities, repositories, adapters implementing ports
  <name>.module.ts  the Nest module
  public.ts         the only thing other modules may import
```

**Dependencies point inward.** `api` depends on `application` depends on `domain`.
`infrastructure` implements interfaces declared in `domain`. `domain` imports nothing from
the other three and nothing from Nest.

**A module is reachable only through `public.ts`.** ESLint enforces this. If you need
something from another module that its barrel does not export, the question is whether
that thing should be exported, not whether to reach past the barrel.

**Modules do not import each other's TypeORM entities** to join across boundaries. Cross
boundaries with an identifier and a query, or with a domain event.

## Naming

| Thing          | Convention                    | Example                           |
| -------------- | ----------------------------- | --------------------------------- |
| Use-case class | Verb, noun, `UseCase`         | `CreateBookingHoldUseCase`        |
| Controller     | Plural resource               | `BookingsController`              |
| TypeORM entity | Singular, `Entity`            | `BookingEntity`                   |
| Port interface | Role, not technology          | `PaymentProvider`, not `Paystack` |
| Adapter        | Technology, then port         | `SandboxPaymentProvider`          |
| DTO            | Operation, direction          | `CreateBookingRequestDto`         |
| File           | kebab-case, matching the type | `create-booking-hold.use-case.ts` |
| Database table | plural snake_case             | `booking_holds`                   |
| Column         | snake_case                    | `available_at`                    |

Booleans read as assertions: `isPublished`, `hasActiveMandate`, `canApprovePayout`. Not
`published` or `flag`.

## Use-cases

One class, one operation, one public method. If a class has `create`, `update` and
`cancel` on it, it is three classes.

```ts
@Injectable()
export class CreateBookingHoldUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly availability: AvailabilityService,
    private readonly outbox: OutboxService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(command: CreateBookingHoldCommand): Promise<BookingHold> {
    // 1. authorize, in here, not only on the route
    // 2. load what is needed
    // 3. decide, using domain rules
    // 4. persist, audit and publish events in one transaction
  }
}
```

Controllers parse, call one use-case and serialise. No business logic, no repository
access, no conditional on domain state.

## Money

Always `Money`: an integer in minor units plus an ISO 4217 code. Import the helpers from
the contracts package.

```ts
import {
  addMoney,
  money,
  multiplyMoney,
} from '@officialjwise/property-booking-contracts';

const nightly = money(45_000, 'GHS'); // GHS 450.00
const commission = multiplyMoney(nightly, 0.15); // half-even by default
```

- Never a float. Never a bare number passed as an amount.
- Never mix currencies; the helpers throw rather than guess.
- Round once, at a documented point, with an explicit mode. Repeated `half-up` biases a
  ledger upward, which is why `half-even` is the default.
- Splitting an amount uses `allocateMoney`, which distributes the remainder so the parts
  sum back to the original.
- `formatMoney` is for display only. Never parse its output.

## Time

- Instants are `timestamptz`, stored UTC.
- **A stay date, an availability date and a cancellation deadline are local calendar dates
  at the property**, not instants. Store the property's IANA zone and evaluate against it.
- Never read the server's local zone. `TZ=UTC` is set in tests precisely so a machine
  configured differently cannot hide a bug.
- Date arithmetic across a daylight-saving transition needs a test. It is the classic
  off-by-one-hour that only appears twice a year.
- `Clock` is injected, never `Date.now()` in business logic. Tests use `FixedClock` and
  advance it, so an expiry test takes a millisecond rather than fifteen minutes.

## Errors

Every deliberate failure is an `AppError` carrying a stable `ErrorCode`.

```ts
throw new AppError(
  ErrorCode.HOLD_EXPIRED,
  'That hold has expired. Re-quote and try again.',
);
throw notFound('Listing');
throw new AppError(ErrorCode.PUBLISH_GATE_FAILED, undefined, {
  unmetConditions: ['mandate_missing', 'no_approved_media'],
});
```

- The code is the contract. The message is for humans and may be reworded freely.
- Never leak a stack trace, a SQL string, a constraint name or an internal identifier.
- Authentication failures are uniform: unknown identifier, wrong credential and
  unverified account are indistinguishable, in content and in timing.
- Put diagnostic detail in `context`, which is logged and never serialised to the client.
- A thrown `Error` that is not an `AppError` is a bug. It becomes a bare `INTERNAL_ERROR`.

## Validation and serialisation

- Validate at the edge with DTOs. `whitelist` strips undeclared properties and
  `forbidNonWhitelisted` rejects them, because a client sending `isAdmin: true` deserves a
  refusal rather than a silent drop.
- Serialise through an explicit allowlist. **Never return a TypeORM entity from a
  controller.** The day someone adds a column is the day it leaks.
- A response type in `packages/contracts` plus an `implements` clause on the DTO keeps
  the two from drifting: change the contract and the DTO stops compiling.

## Asynchrony

- No floating promises. The linter blocks them. A fire-and-forget database write is a lost
  write.
- Everything crossing the process boundary has a timeout, a bounded retry with backoff,
  and a circuit breaker.
- Side effects outside the database go through the outbox. Never send a notification
  before the transaction commits.
- Handlers are idempotent. Delivery is at-least-once, always.

## Logging

- Structured, through the injected logger. `console.log` is a lint error.
- Never log a credential, token, one-time code, payment payload, verification document or
  precise coordinate. The redaction layer catches these, and it is a safety net rather
  than permission to be careless.
- Log identifiers, not contents: `listingId`, not the listing.
- Levels: `error` is something we must fix, `warn` is something we should look at,
  `info` is a business-significant event, `debug` is for development.

## TypeScript

- `strict`, plus `noUncheckedIndexedAccess`, `noImplicitOverride`, `noImplicitReturns`,
  `noUnusedLocals` and `noUnusedParameters`.
- `any` is a lint error. So is an unsafe assignment from one. Use `unknown` and narrow.
- A suppression comment needs a stated reason on the line above. A bare
  `eslint-disable-next-line` fails review.
- Prefer `type` imports, which the linter enforces, so runtime imports stay honest.
- Enums are frozen objects with a derived union type, not TypeScript `enum`: they erase
  cleanly, survive JSON round-trips and can be iterated.

## Comments

Comment the **why**, never the what.

```ts
// Bad: increment the attempt counter
attempts += 1;

// Good: the claim pushes available_at forward so it doubles as a lease. A relay
// that dies mid-batch releases its rows when the lease lapses.
```

A comment explaining a non-obvious trade-off, a constraint from the specification, or a
bug that a line prevents is worth keeping. A comment restating the code is noise that
goes stale.

## What not to build

Speed matters, so do not spend time on:

- An abstraction with one implementation and no second one planned
- An interface over a DTO
- A barrel file for an internal folder
- A repository wrapper that only forwards to TypeORM
- A coverage percentage target
- A decision record for a reversible choice

Do not skip: invariant evidence, migration review, authorization tests, the contracts
package, or `pnpm verify`.
