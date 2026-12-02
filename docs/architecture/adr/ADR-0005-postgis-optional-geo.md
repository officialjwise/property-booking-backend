# ADR-0005: Canonical numeric coordinates, PostGIS as an optimisation

- **Status:** Accepted
- **Date:** 2026-12-02
- **Requirements:** PROP-004, SEA-013, CON-10

## Context

Map search and radius search need a spatial index to be fast at the modelled catalogue
size. PostGIS is the obvious answer and the production target.

It is not reliably present everywhere the code runs. Some managed Postgres offerings do
not enable it, some CI images do not carry it, and it was unavailable in the environment
where this foundation was built and verified. A schema that hard-requires the extension
turns "run the tests" into "first install a database extension", and a test suite that is
awkward to run is a test suite that gets skipped.

## Options

**Require PostGIS.** Simplest code, and the migration fails wherever the extension is
missing. Developers either install it or stop running the geo tests.

**Never use PostGIS.** Portable, and gives up the spatial index that makes map search
viable at scale.

**Canonical numeric coordinates, with PostGIS as a derived optimisation.** Both paths
exist, one is chosen at boot.

## Decision

`latitude` and `longitude` are `numeric(9,6)` columns and are the source of truth.
Nothing is lost if PostGIS is absent, because PostGIS holds nothing that the numeric
columns do not.

Where the extension exists, a `geography(Point, 4326)` column and a GIST index are
maintained from those values, and spatial queries take the indexed path.

The migration attempts `CREATE EXTENSION postgis` inside an exception handler and
continues with a notice if it fails. A missing extension is a slower query, not a broken
deploy.

`GeoCapability` probes `pg_extension` once at startup. `GeoSearchStrategy` has two
implementations behind one interface:

| Strategy         | Query                                                             |
| ---------------- | ----------------------------------------------------------------- |
| PostGIS          | `ST_DWithin(location, point, radius)` against the GIST index      |
| Numeric fallback | A bounding box on indexed lat and lon, then a great-circle filter |

The bounding box narrows with an index before the trigonometry runs, so the fallback is
usable rather than merely correct.

**A parity test asserts both strategies return the same rows for the same fixture.**
Without it the fallback is a second implementation nobody checks, which is how the two
drift and the environment without PostGIS starts returning different results.

## Consequences

**Good.** The full test suite runs anywhere Postgres runs. Production keeps indexed
spatial performance. Deployment is not blocked on a managed provider's extension list.
Address privacy is simpler to enforce, because the precise coordinate is an ordinary
column that the serialiser allowlist can withhold.

**Bad.** Two implementations of one query, and the parity test is the price of that. The
fallback does not support polygon search, so arbitrary drawn polygons are a PostGIS-only
feature and are declared as such. A denormalised geography column must be kept in step
with the numeric columns, which is a trigger or an explicit write in the repository.

**Revisit when** polygon search becomes launch-critical, or when every target environment
is confirmed to carry PostGIS. At that point the fallback and its parity test can be
deleted rather than maintained.
