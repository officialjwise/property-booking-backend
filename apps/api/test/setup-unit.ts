/**
 * Unit suite setup.
 *
 * Deliberately almost empty. A unit test here touches no database, no Redis,
 * no clock and no network: if a test needs any of those it belongs in the
 * integration suite, where it runs against the real thing rather than a mock
 * that agrees with whatever the code does.
 */
import 'reflect-metadata';

process.env.NODE_ENV = 'test';
process.env.TZ = 'UTC';
