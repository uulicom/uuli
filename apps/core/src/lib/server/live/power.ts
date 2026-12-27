// Physical sleep suspends execution budgets. Never extend a user grant or
// replace wall time for authentication, permission or session expiry.
export type SystemEvent = 'system:will-sleep' | 'system:did-wake';
export class AwakeClock {
  private started?: number;
  private excluded = 0;
  private read: () => number;
  private listeners = new Set<(event: SystemEvent) => void>();
  constructor(read = () => performance.now()) {
    this.read = read;
  }
  now = () => (this.started ?? this.read()) - this.excluded;
  get sleeping() {
    return this.started !== undefined;
  }
  on(listener: (event: SystemEvent) => void) {
    this.listeners.add(listener);
    if (this.sleeping) listener('system:will-sleep');
    return () => this.listeners.delete(listener);
  }
  event(event: SystemEvent) {
    if (event === 'system:will-sleep') {
      if (this.sleeping) return;
      this.started = this.read();
    } else {
      if (this.started !== undefined) this.excluded += Math.max(0, this.read() - this.started);
      this.started = undefined;
    }
    for (const listener of this.listeners) listener(event);
  }
}
export const powerClock = new AwakeClock();
