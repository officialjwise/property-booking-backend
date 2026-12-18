import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AppConfigModule } from '@/config/config.module';
import { ENTITIES } from './entities';
import { QueryLogger, statementsAllowedIn } from './query-logger';
import { MIGRATIONS } from './migrations';
import { SESSION_OPTIONS } from './session-options';
import { GeoCapability } from './geo/geo-capability';

@Global()
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        type: 'postgres' as const,
        url: config.database.url,
        ssl: config.database.ssl ? { rejectUnauthorized: false } : false,
        entities: ENTITIES,
        migrations: MIGRATIONS,
        migrationsTableName: 'schema_migrations',
        // Never true. The migrations are the schema. See CLAUDE.md.
        synchronize: false,
        migrationsRun: false,
        logger: new QueryLogger({
          levels: config.database.logging ? ['query', 'error', 'warn'] : ['error'],
          statements: statementsAllowedIn(config.env),
        }),
        logging: config.database.logging
          ? (['query', 'error', 'warn'] as const)
          : ['error' as const],
        poolSize: config.database.poolMax,
        extra: {
          max: config.database.poolMax,
          statement_timeout: 60_000,
          options: SESSION_OPTIONS,
          idle_in_transaction_session_timeout: 30_000,
          application_name: `pmtp-${config.role}`,
        },
      }),
    }),
  ],
  providers: [
    {
      provide: GeoCapability,
      inject: [DataSource],
      useFactory: async (dataSource: DataSource): Promise<GeoCapability> => {
        const capability = new GeoCapability(dataSource);
        await capability.probe();
        return capability;
      },
    },
  ],
  exports: [TypeOrmModule, GeoCapability],
})
export class DatabaseModule {}
