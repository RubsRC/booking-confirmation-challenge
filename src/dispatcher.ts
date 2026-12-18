import type { Channel } from "./channel.js";
import type { Delivery, Store } from "./store/store.js";

export interface DispatcherOptions {
  pollMs: number;
  sendTimeoutMs: number;
  /** Must be longer than the send timeout, or a slow send could overlap with the next one. */
  leaseMs: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Attempts before a delivery is flagged for alerting. It is still retried after that. */
  stuckAfter: number;
  maxInFlight: number;
}

const DEFAULTS: DispatcherOptions = {
  pollMs: 500,
  sendTimeoutMs: 5_000,
  leaseMs: 15_000,
  baseDelayMs: 1_000,
  maxDelayMs: 60_000,
  stuckAfter: 10,
  maxInFlight: 50,
};

/** Keeps sending every pending confirmation until it is acknowledged. */
export class Dispatcher {
  private readonly options: DispatcherOptions;
  private readonly inFlight = new Set<Promise<void>>();
  private loop: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly store: Store,
    private readonly channel: Channel,
    options: Partial<DispatcherOptions> = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
    if (this.options.leaseMs <= this.options.sendTimeoutMs) {
      throw new Error("leaseMs must be longer than sendTimeoutMs");
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.poll();
  }

  /** Stops claiming deliveries and waits for the sends already under way. */
  async stop(): Promise<void> {
    this.running = false;
    clearTimeout(this.timer);
    await this.loop;
    await Promise.all(this.inFlight);
  }

  private poll(): void {
    this.loop = this.startDueAttempts()
      .catch((error) => console.error("Could not claim deliveries, will try again:", error))
      .then(() => {
        if (this.running) this.timer = setTimeout(() => this.poll(), this.options.pollMs);
      });
  }

  // Sends are started but not awaited, so a slow device only holds up one of the slots.
  private async startDueAttempts(): Promise<void> {
    const free = this.options.maxInFlight - this.inFlight.size;
    if (free <= 0) return;

    const claimed = await this.store.claimDue(() => Date.now(), this.options.leaseMs, free);
    for (const delivery of claimed) {
      const attempt = this.attempt(delivery)
        // Not lost: the lease expires and the delivery is claimed again.
        .catch((error) => console.error(`Delivery ${delivery.id}: attempt not recorded:`, error))
        .finally(() => this.inFlight.delete(attempt));
      this.inFlight.add(attempt);
    }
  }

  private async attempt({ id, attempts, contactAttempts, contactVersion }: Delivery): Promise<void> {
    // An ack for an earlier attempt, or a contact change, may have landed while this one
    // was being claimed. After a change nothing more goes to the old contact: the change
    // released the lease and made the next attempt due now, for the new contact.
    const delivery = await this.store.findDelivery(id);
    if (delivery?.status !== "PENDING" || delivery.contactVersion !== contactVersion) return;

    const lastError = await this.send(delivery);

    // Scheduled even when the send worked: only an ack ends the retries. The backoff and
    // `stuck` count attempts to the current contact, so a new contact starts afresh.
    const { baseDelayMs, maxDelayMs, stuckAfter } = this.options;
    const stuck = contactAttempts >= stuckAfter;
    const scheduled = await this.store.finishAttempt(id, attempts, contactVersion, {
      nextAttemptAt: Date.now() + retryDelay(contactAttempts, baseDelayMs, maxDelayMs),
      lastError,
      stuck,
    });
    if (scheduled && contactAttempts === stuckAfter) {
      console.warn(`Delivery ${id}: stuck, no ack after ${contactAttempts} attempts; still retrying`);
    }
  }

  /** Returns what went wrong, or null if the channel accepted the message. */
  private async send(delivery: Delivery): Promise<string | null> {
    const timeout = new AbortController();
    const timer = setTimeout(
      () => timeout.abort(new Error(`no answer in ${this.options.sendTimeoutMs} ms`)),
      this.options.sendTimeoutMs,
    );
    try {
      await this.channel.send(
        {
          channel: delivery.target.channel,
          to: delivery.target.to,
          confirmationCode: delivery.code,
          reservationId: delivery.reservationId,
          deliveryId: delivery.id,
          ackToken: delivery.ackToken,
        },
        timeout.signal,
      );
      return null;
    } catch (error) {
      return describe(error);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Doubles with each attempt up to `max`, then picks a random point in the upper half. */
export function retryDelay(attempt: number, base: number, max: number): number {
  const backoff = Math.min(max, base * 2 ** (attempt - 1));
  return Math.round(backoff / 2 + Math.random() * (backoff / 2));
}

/** fetch hides the useful part, such as ECONNREFUSED, in `cause`. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error.cause as { code?: string } | undefined)?.code;
  return code ? `${error.message} (${code})` : error.message;
}
