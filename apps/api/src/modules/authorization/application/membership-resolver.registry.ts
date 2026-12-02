import { Injectable } from '@nestjs/common';
import { Contributions } from '@/common/extension/contributions';
import type { OrganizationMembership } from '../domain/subject';

export type MembershipResolver = (userId: string) => Promise<readonly OrganizationMembership[]>;

/**
 * Where a subject's organization memberships come from.
 *
 * The organizations module (phase 2) owns memberships and contributes its
 * resolver here from `onModuleInit`. Authorization depends on this contract,
 * never on the organizations module, so each can use the other's public
 * surface without an import cycle. With nothing registered a subject has no
 * memberships, which is the fail-closed answer: an empty organization scope.
 */
@Injectable()
export class MembershipResolverRegistry {
  private readonly resolvers = new Contributions<MembershipResolver>();

  /** Returns a function that withdraws the resolver again. */
  register(resolver: MembershipResolver): () => void {
    return this.resolvers.register(resolver);
  }

  async membershipsOf(userId: string): Promise<readonly OrganizationMembership[]> {
    const resolvers = this.resolvers.all();
    if (resolvers.length === 0) {
      return [];
    }
    const results = await Promise.all(resolvers.map((resolve) => resolve(userId)));
    return results.flat();
  }
}
