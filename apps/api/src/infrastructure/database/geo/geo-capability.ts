import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';

/**
 * Is PostGIS available in this database?
 *
 * Production runs with it and gets an indexed spatial query. CI and some
 * managed environments do not have the extension, and the application falls
 * back to a bounding box plus a great-circle distance over the canonical
 * numeric latitude and longitude columns.
 *
 * The decision is made once at boot rather than per query, and the search
 * module keeps one implementation per path with a parity test asserting they
 * return the same rows for the same fixture. See ADR-0005.
 */
export class GeoCapability {
  private readonly logger = new Logger(GeoCapability.name);
  private postgisAvailable = false;
  private probed = false;

  constructor(private readonly dataSource: DataSource) {}

  async probe(): Promise<void> {
    try {
      const rows: Array<{ present: boolean }> = await this.dataSource.query(
        `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'postgis') AS present`,
      );
      this.postgisAvailable = rows[0]?.present === true;
    } catch (error) {
      this.postgisAvailable = false;
      this.logger.warn(
        `Could not determine PostGIS availability, assuming absent: ${String(error)}`,
      );
    }
    this.probed = true;
    this.logger.log(
      this.postgisAvailable
        ? 'PostGIS detected: spatial queries use the indexed geography path'
        : 'PostGIS not present: spatial queries use the bounding box and great-circle fallback',
    );
  }

  get hasPostgis(): boolean {
    if (!this.probed) {
      throw new Error('GeoCapability.probe() must run before the capability is read');
    }
    return this.postgisAvailable;
  }

  /** Test seam: force a strategy without touching a database. */
  static fixed(hasPostgis: boolean): GeoCapability {
    const capability = Object.create(GeoCapability.prototype) as GeoCapability;
    Object.assign(capability, {
      logger: new Logger(GeoCapability.name),
      postgisAvailable: hasPostgis,
      probed: true,
    });
    return capability;
  }
}
