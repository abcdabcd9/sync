export type CinemaOrientation = 'adaptive' | 'portrait' | 'landscape' | 'locked';

/** A focused route owns its requested orientation until it releases its lease. */
export function createCinemaOrientationOwner(lock: (orientation: CinemaOrientation) => Promise<void>) {
  const leases = new Map<symbol, CinemaOrientation>();
  let requested: CinemaOrientation = 'portrait';
  let applied: CinemaOrientation | undefined;
  let revision = 0;
  let inFlight = false;

  function reconcile() {
    requested = [...leases.values()].at(-1) ?? 'portrait';
    revision += 1;
    if (inFlight) return;
    inFlight = true;

    // Coalesce focus/cleanup in the same turn and let an already issued native call settle.
    // Dispatching a newer lock before that point can let the old native lock win.
    void Promise.resolve().then(async () => {
      let handled: number;
      do {
        handled = revision;
        const next = requested;
        if (next === applied) continue;
        try {
          await lock(next);
          applied = next;
        } catch {
          // A refused OS request does not block the next lease or spin on the same request.
          applied = undefined;
        }
      } while (handled !== revision);
      inFlight = false;
    });
  }

  return function claim(orientation: CinemaOrientation) {
    const lease = Symbol();
    leases.set(lease, orientation);
    reconcile();
    return () => {
      if (leases.delete(lease)) reconcile();
    };
  };
}
