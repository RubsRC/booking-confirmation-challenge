import type { Contact } from "../contact.js";

/** Timestamps are epoch milliseconds. */
export interface Booking {
  code: string;
  reservationId: string;
  /** The contact given when the booking was made. It never changes, so a retried POST still matches. */
  guest: Contact;
  createdAt: number;
}

export interface Delivery {
  id: string;
  code: string;
  reservationId: string;
  /** Where the channel sends the confirmation: the guest's current contact. */
  target: Contact;
  /** Starts at 1 and goes up with each contact change. */
  contactVersion: number;
  status: "PENDING" | "DELIVERED";
  /** All attempts, never reset. The number a claim returns identifies that attempt. */
  attempts: number;
  /** Attempts to the current contact. Reset by a contact change; drives the backoff and `stuck`. */
  contactAttempts: number;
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

export type ContactChangeResult =
  | { outcome: "changed" | "delivered" | "not_found" }
  | { outcome: "unchanged"; status: Delivery["status"] };

export type AckResult = "delivered" | "already_delivered" | "wrong_token" | "not_found";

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
   * Schedules the next attempt and releases the lease. `attempt` and `contactVersion`
   * are what the claim returned. Does nothing and returns false if the delivery was
   * acknowledged meanwhile, if the lease expired and a newer attempt has started, or
   * if the contact changed: a late attempt to an old contact must not touch the new one.
   */
  finishAttempt(
    id: string,
    attempt: number,
    contactVersion: number,
    result: AttemptResult,
  ): Promise<boolean>;

  /**
   * Points a pending delivery at a new contact in one atomic step: a new ack token,
   * the contact version up by one, the per-contact count back to 0, the lease cleared
   * and the next attempt due at `now`.
   * - `unchanged`: it is already the current contact (also after the ack); nothing changes.
   * - `delivered`: already acknowledged, so it is too late to change.
   */
  changeContact(
    reservationId: string,
    contact: Contact,
    ackToken: string,
    now: number,
  ): Promise<ContactChangeResult>;

  /**
   * Final: no more attempts. The token is checked in the same step, so an ack carrying
   * the token of an earlier contact can't count, even if it races a contact change.
   * A repeated ack with the right token returns `already_delivered`.
   */
  markDelivered(id: string, ackToken: string, now: number): Promise<AckResult>;

  stats(): Promise<DeliveryStats>;
}
