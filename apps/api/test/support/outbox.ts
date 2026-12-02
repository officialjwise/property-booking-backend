import type { OutboxRelayService } from '../../src/modules/outbox/application/outbox-relay.service';

/**
 * Delivers every due outbox event, including any that handlers publish in
 * turn. The relay only runs on its own in the worker role, so the suites
 * deliver explicitly, which keeps them deterministic.
 */
export async function drainOutbox(relay: OutboxRelayService): Promise<void> {
  while ((await relay.drain()) > 0) {
    // keep going until a pass delivers nothing
  }
}
