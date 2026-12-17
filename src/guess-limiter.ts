/**
 * Slows down guessing of confirmation codes. Only lookups that find nothing count,
 * so guests opening their own booking are never limited by it.
 */
export class GuessLimiter {
  private misses = new Map<string, number>();
  private windowEnds = 0;

  constructor(
    private readonly maxMisses = 20,
    private readonly windowMs = 60_000,
  ) {}

  /**
   * Counts a lookup as a miss before it runs, so parallel requests can't slip past the limit.
   * Returns 0 if it may go ahead, or the milliseconds to wait.
   */
  take(client: string): number {
    const now = Date.now();
    if (now >= this.windowEnds) {
      this.misses = new Map(); // one window for everyone, so old clients don't pile up in memory
      this.windowEnds = now + this.windowMs;
    }
    const misses = this.misses.get(client) ?? 0;
    if (misses >= this.maxMisses) return this.windowEnds - now;
    this.misses.set(client, misses + 1);
    return 0;
  }

  /** The lookup found a booking, so it wasn't a miss after all. */
  giveBack(client: string): void {
    const misses = this.misses.get(client) ?? 0;
    if (misses > 0) this.misses.set(client, misses - 1);
  }
}
