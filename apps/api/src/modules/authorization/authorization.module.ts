import { Module } from '@nestjs/common';
import { RolesGuard, StepUpGuard } from './api/guards';
import { AuthorizationService } from './application/authorization.service';
import { MembershipResolverRegistry } from './application/membership-resolver.registry';

@Module({
  providers: [AuthorizationService, MembershipResolverRegistry, RolesGuard, StepUpGuard],
  exports: [AuthorizationService, MembershipResolverRegistry, RolesGuard, StepUpGuard],
})
export class AuthorizationModule {}
