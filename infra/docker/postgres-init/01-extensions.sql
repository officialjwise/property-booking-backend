-- Runs once when the container's data directory is first created.
-- PostGIS is optional at the application level (see ADR-0005), but when the
-- image provides it we enable it so the geo path takes the indexed route.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- A second database used only by the integration and e2e suites, so a test
-- run can never truncate the development data.
SELECT 'CREATE DATABASE pmtp_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'pmtp_test')\gexec
