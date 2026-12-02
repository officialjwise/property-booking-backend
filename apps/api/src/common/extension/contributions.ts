/**
 * An open set of implementations that other modules contribute at startup.
 *
 * This is how a module depends on a capability without importing the module
 * that provides it: authorization asks for organization memberships, identity
 * asks whether anything blocks closing an account, and the modules that own
 * those answers register them here from their own `onModuleInit`. The
 * dependency points at the contract, never at the provider, so there is no
 * import cycle and a missing provider means an empty answer rather than a
 * crash.
 */
export class Contributions<T> {
  private readonly items: T[] = [];

  /** Returns a function that withdraws the contribution again. */
  register(item: T): () => void {
    this.items.push(item);
    return () => {
      const index = this.items.indexOf(item);
      if (index >= 0) {
        this.items.splice(index, 1);
      }
    };
  }

  /** A snapshot, so a contribution registered mid-iteration cannot disturb a caller. */
  all(): readonly T[] {
    return [...this.items];
  }
}
