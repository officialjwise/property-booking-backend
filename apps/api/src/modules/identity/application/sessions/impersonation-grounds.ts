import { Injectable } from '@nestjs/common';
import { Contributions } from '@/common/extension/contributions';

/** What an impersonation stands on, as its owner reads it now. */
export interface ImpersonationGround {
  readonly userId: string;
  readonly startedBy: string;
  readonly staffSessionId: string;
  readonly expiresAt: Date;
}

/**
 * Null unless the impersonation is live at `now`: not ended, not expired, and
 * every ground it was started on still standing.
 */
export type ImpersonationGroundResolver = (
  impersonationId: string,
  now: Date,
) => Promise<ImpersonationGround | null>;

/**
 * Where an impersonation token's grounds are read, on every request. ADM-025.
 *
 * Identity signs and checks the token, and checks the two people (the staff
 * member's session and role, the user's standing). Whether the impersonation
 * itself still stands (its case open, its consent in force, its time not run
 * out) belongs to the module that keeps it, support, which contributes the
 * resolver. With none contributed, no impersonation token is accepted.
 */
@Injectable()
export class ImpersonationGrounds {
  private readonly resolvers = new Contributions<ImpersonationGroundResolver>();

  /** Returns a function that withdraws the resolver again. */
  register(resolver: ImpersonationGroundResolver): () => void {
    return this.resolvers.register(resolver);
  }

  /** Every resolver must agree; one that finds nothing refuses it. */
  async resolve(impersonationId: string, now: Date): Promise<ImpersonationGround | null> {
    const resolvers = this.resolvers.all();
    if (resolvers.length === 0) {
      return null;
    }
    let found: ImpersonationGround | null = null;
    for (const resolver of resolvers) {
      const ground = await resolver(impersonationId, now);
      if (!ground) {
        return null;
      }
      found ??= ground;
    }
    return found;
  }
}
