/**
 * Sent as each connection opens. PostgreSQL compiles a query it thinks
 * dear, and its guess counts rows a `LIMIT` never reads: a dated search was
 * compiled for 1.2 s to save milliseconds (SEA-005, at 250,000 listings).
 * Every query here is short, so none is compiled.
 */
export const SESSION_OPTIONS = '-c jit=off';
