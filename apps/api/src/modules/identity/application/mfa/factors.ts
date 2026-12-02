import type { EntityManager } from 'typeorm';
import { notFound } from '@/common/errors/app-error';
import type { MfaFactorResource } from '@/modules/authorization/public';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';

/**
 * A factor that has not been removed, optionally row-locked, or `404`. A
 * removed factor is history kept for the audit trail, not a resource anyone
 * can act on.
 */
export async function findLiveFactor(
  manager: EntityManager,
  factorId: string,
  options: { readonly lock?: boolean } = {},
): Promise<MfaFactorEntity> {
  const factor = await manager.getRepository(MfaFactorEntity).findOne({
    where: { id: factorId },
    ...(options.lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
  });
  if (!factor || factor.status === 'removed') {
    throw notFound('Factor');
  }
  return factor;
}

/**
 * A factor as authorization sees it. Whether it is its owner's last active
 * factor is counted, not assumed, so the rule keeping staff on two-step
 * verification holds when more kinds of factor exist.
 */
export async function factorResource(
  manager: EntityManager,
  factor: MfaFactorEntity,
): Promise<MfaFactorResource> {
  const isActive = factor.status === 'active';
  const activeFactors = isActive
    ? await manager
        .getRepository(MfaFactorEntity)
        .countBy({ userId: factor.userId, status: 'active' })
    : 0;
  return {
    type: 'mfa_factor',
    id: factor.id,
    ownerId: factor.userId,
    isLastActiveFactor: isActive && activeFactors === 1,
  };
}

/** Takes every factor of a status out of use, keeping the rows and dropping their secrets. */
export async function retireFactors(
  manager: EntityManager,
  userId: string,
  status: 'pending' | 'active',
  now: Date,
): Promise<string[]> {
  const result = await manager
    .createQueryBuilder()
    .update(MfaFactorEntity)
    .set({ status: 'removed', secretCiphertext: null, removedAt: now })
    .where('user_id = :userId AND status = :status', { userId, status })
    .returning(['id'])
    .execute();
  return (result.raw as Array<{ id: string }>).map((row) => row.id);
}
