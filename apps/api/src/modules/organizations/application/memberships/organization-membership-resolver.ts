import { Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { MembershipResolverRegistry } from '@/modules/authorization/public';
import { activeMembershipsOf } from '../shared/organization-access';

/**
 * Gives every subject its organization memberships, read on every request.
 * So removing a membership ends the member's access on their very next
 * request, not when a token happens to expire (ORG-012).
 *
 * Memberships of a suspended or closed organization still resolve: the
 * members can see what the organization owes and is owed (ORG-005), and
 * every action checks the organization's status for itself.
 */
@Injectable()
export class OrganizationMembershipResolver implements OnModuleInit, OnModuleDestroy {
  private withdraw: (() => void) | null = null;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: MembershipResolverRegistry,
  ) {}

  onModuleInit(): void {
    this.withdraw = this.registry.register((userId) =>
      activeMembershipsOf(this.dataSource.manager, userId),
    );
  }

  onModuleDestroy(): void {
    this.withdraw?.();
    this.withdraw = null;
  }
}
