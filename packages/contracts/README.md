# @officialjwise/property-booking-contracts

Shared API contracts for the property booking backend: enums, error codes, money and date
primitives, pagination shapes and header names. Used by the backend and by every client.

No runtime dependencies. Safe in a browser bundle.

## Install

The package is published to GitHub Packages on every tagged release.

Add to `.npmrc` in your project:

```
@officialjwise:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

Then:

```bash
pnpm add @officialjwise/property-booking-contracts
```

Each GitHub release also attaches the tarball, `openapi.json` and the Postman collection,
so you can pin to an exact build without a registry.

## Use

```ts
import {
  ErrorCode,
  isApiErrorBody,
  money,
  addMoney,
  formatMoney,
  BookingStatus,
  Header,
  type CursorPage,
  type ApiErrorBody,
} from '@officialjwise/property-booking-contracts';

// Money is always integer minor units plus a currency. Never a float.
const nightly = money(45000, 'GHS'); // GHS 450.00
const cleaning = money(5000, 'GHS');
formatMoney(addMoney(nightly, cleaning)); // "GHS 500.00"

// Errors are one shape, switched on a stable code.
async function handle(response: Response) {
  if (response.ok) return response.json();
  const body: unknown = await response.json();
  if (isApiErrorBody(body)) {
    if (body.error.code === ErrorCode.HOLD_EXPIRED) {
      // re-quote and try again
    }
    console.error(body.error.correlationId); // quote this when reporting a problem
  }
}
```

## Versioning

Semantic versioning, tied to the API. A major bump means a breaking contract change:
a removed or renamed field, a removed error code, a changed enum string, or a field that
became required. The release notes say exactly what moved.
