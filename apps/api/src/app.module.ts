import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ClockModule } from './common/clock/clock.module';
import { AllExceptionsFilter } from './common/errors/all-exceptions.filter';
import { IdempotencyInterceptor } from './common/idempotency/idempotency.interceptor';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { LoggingModule } from './common/logging/logging.module';
import { isSearchRoute } from './common/throttling/search-rate-limit';
import { isSensitiveRoute } from './common/throttling/sensitive-rate-limit';
import { APP_CONFIG, type AppConfig } from './config/app-config';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './infrastructure/database/database.module';
import { RedisModule } from './infrastructure/redis/redis.module';
import { AuditModule } from './modules/audit/public';
import { AuthorizationModule, RolesGuard, StepUpGuard } from './modules/authorization/public';
import { HealthModule } from './modules/health/health.module';
import { AccessTokenGuard, IdentityModule } from './modules/identity/public';
import { LeadsModule } from './modules/leads/public';
import { ListingsModule } from './modules/listings/public';
import { MandatesModule } from './modules/mandates/public';
import { MediaModule } from './modules/media/public';
import { ModerationModule } from './modules/moderation/public';
import { NotificationsModule } from './modules/notifications/public';
import { OrganizationsModule } from './modules/organizations/public';
import { OutboxModule } from './modules/outbox/public';
import { PropertiesModule } from './modules/properties/public';
import { VerificationModule } from './modules/verification/public';
import { SearchModule } from './modules/search/public';
import { TrackingModule } from './modules/tracking/public';
import { ViewingsModule } from './modules/viewings/public';
import { RatesModule } from './modules/rates/public';
import { BookingsModule } from './modules/bookings/public';
import { LedgerModule } from './modules/ledger/public';
import { PayoutsModule } from './modules/payouts/public';
import { FeesModule } from './modules/fees/public';
import { StorefrontsModule } from './modules/storefronts/public';
import { AdvertisingModule } from './modules/advertising/public';
import { AnalyticsModule } from './modules/analytics/public';
import { BackOfficeModule } from './modules/backoffice/public';
import { DashboardsModule } from './modules/dashboards/public';
import { PartnerSurfaceGuard, PartnersModule } from './modules/partners/public';
import { SettingsModule } from './modules/settings/public';
import { SupportModule } from './modules/support/public';

/**
 * The composition root.
 *
 * Platform concerns first, then domain modules. Each domain module added in a
 * later phase appears in the list below and nowhere else: a module is never
 * imported into another module's internals.
 */
@Module({
  imports: [
    /* platform */
    AppConfigModule,
    ClockModule,
    LoggingModule,
    DatabaseModule,
    RedisModule,
    ScheduleModule.forRoot(),
    ThrottlerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        throttlers: [
          {
            name: 'default',
            // Throttler takes milliseconds.
            ttl: config.throttle.ttlSeconds * 1_000,
            limit: config.throttle.limit,
          },
          {
            // Unauthenticated routes that test a credential or send email.
            name: 'sensitive',
            ttl: config.throttle.ttlSeconds * 1_000,
            limit: config.throttle.authLimit,
            skipIf: (context) => !isSensitiveRoute(context),
          },
          {
            // Public search and the map. SEA-029.
            name: 'search',
            ttl: config.throttle.ttlSeconds * 1_000,
            limit: config.search.throttleLimit,
            skipIf: (context) => !isSearchRoute(context),
          },
        ],
      }),
    }),

    /* cross-cutting */
    AuditModule,
    OutboxModule,
    IdempotencyModule,

    /* domain modules */
    AuthorizationModule,
    NotificationsModule,
    IdentityModule,
    OrganizationsModule,
    VerificationModule,
    PropertiesModule,
    MandatesModule,
    ModerationModule,
    ListingsModule,
    MediaModule,
    SearchModule,
    LeadsModule,
    ViewingsModule,
    TrackingModule,
    RatesModule,
    BookingsModule,
    LedgerModule,
    PayoutsModule,
    FeesModule,
    StorefrontsModule,
    AdvertisingModule,
    PartnersModule,
    AnalyticsModule,
    BackOfficeModule,
    DashboardsModule,
    SupportModule,
    SettingsModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    /*
     * Global guards run in this order. Throttling first, so a flood is turned
     * away before any token is checked. Authentication next, closed by
     * default: every route needs a valid access token unless marked
     * @Public(). Then the two early-rejection guards, which read @Roles and
     * @RequireStepUp. None of them is the real authorization decision; that
     * is made in each use-case against the specific resource.
     */
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // INV-E2: a partner key reaches the partner surface and nothing else.
    { provide: APP_GUARD, useExisting: PartnerSurfaceGuard },
    { provide: APP_GUARD, useExisting: AccessTokenGuard },
    { provide: APP_GUARD, useExisting: RolesGuard },
    { provide: APP_GUARD, useExisting: StepUpGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
