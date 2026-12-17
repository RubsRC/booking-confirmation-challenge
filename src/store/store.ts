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

/** Every method is async, so the storage behind it can change without touching callers. */
export interface Store {
  /**
   * Saves the booking and its delivery in one atomic step, or saves nothing.
   * - `existing`: the reservation already has a booking, which is returned.
   * - `code_taken`: another booking has this code; try again with a new one.
   */
  createBooking(booking: Booking, delivery: Delivery): Promise<CreateResult>;
  findByCode(code: string): Promise<BookingRecord | undefined>;
}
