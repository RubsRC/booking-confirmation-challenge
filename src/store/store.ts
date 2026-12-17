/** Timestamps are epoch milliseconds. */
export interface Booking {
  code: string;
  reservationId: string;
  guest: string;
  createdAt: number;
}

export interface Delivery {
  id: string;
  code: string;
  reservationId: string;
  /** Where the channel sends the confirmation: the guest contact. */
  target: string;
  status: "PENDING" | "DELIVERED";
  attempts: number;
  nextAttemptAt: number;
  leasedUntil: number | null;
  ackToken: string;
  stuck: boolean;
  lastError: string | null;
  createdAt: number;
  deliveredAt: number | null;
}

export interface BookingRecord {
  booking: Booking;
  delivery: Delivery;
}

export type CreateResult =
  | { outcome: "created" }
  | { outcome: "existing"; record: BookingRecord }
  | { outcome: "code_taken" };

export interface AttemptResult {
  nextAttemptAt: number;
  lastError: string | null;
  stuck: boolean;
}

export interface DeliveryStats {
  pending: number;
  /** Pending deliveries that are flagged for alerting. */
  stuck: number;
  delivered: number;
  attempts: number;
  /** From booking to ack. Null until something is delivered. */
  timeToDeliveryMs: { median: number; max: number } | null;
}

/** Every method is async, so the storage behind it can change without touching callers. */
export interface Store {
  /**
   * Saves the booking and its delivery in one atomic step, or saves nothing.
   * - `existing`: the reservation already has a booking, which is returned.
   * - `code_taken`: another booking has this code; try again with a new one.
   */
  createBooking(booking: Booking, delivery: Delivery): Promise<CreateResult>;
  findByCode(code: string): Promise<BookingRecord | undefined>;
  findDelivery(id: string): Promise<Delivery | undefined>;

  /**
   * Takes up to `limit` pending deliveries that are due and not leased: first attempts
   * before retries, then the longest waiting. Leasing them and counting the attempt is
   * one atomic step, so two workers never get the same delivery. If a worker dies, its
   * lease expires and another can take over.
   *
   * It takes a clock, not a time, because the claim may wait behind other writes:
   * a lease counted from before that wait could be over by the time it is saved.
   */
  claimDue(clock: () => number, leaseMs: number, limit: number): Promise<Delivery[]>;

  /**
   * Schedules the next attempt and releases the lease. `attempt` is the number the
   * claim returned. Does nothing and returns false if the delivery was acknowledged
   * meanwhile, or if the lease expired and a newer attempt has started.
   */
  finishAttempt(id: string, attempt: number, result: AttemptResult): Promise<boolean>;

  /** Final: no more attempts. Returns false if it was already delivered or doesn't exist. */
  markDelivered(id: string, now: number): Promise<boolean>;

  stats(): Promise<DeliveryStats>;
}
