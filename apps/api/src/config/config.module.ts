import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, buildAppConfig, type AppConfig } from './app-config';

/**
 * Global so that any module can inject the typed config without importing a
 * module just for it. This is the only global module in the codebase; every
 * other dependency is declared explicitly.
 */
@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: (): AppConfig => buildAppConfig(),
    },
  ],
  exports: [APP_CONFIG],
})
export class AppConfigModule {}
