import { randomBytes, randomUUID } from "node:crypto";
import { generateCode } from "./code.js";
import { type Contact, sameContact } from "./contact.js";
import type { Booking, BookingRecord, Delivery, Store } from "./store/store.js";

const MAX_CODE_TRIES = 10;

export interface BookingInput {
  reservationId: string;
  guest: Contact;
}

export type BookingResult =
  | { outcome: "created" | "existing"; record: BookingRecord }
  | { outcome: "guest_mismatch" };

export class NoFreeCodeError extends Error {
  constructor() {
    super(`No free confirmation code after ${MAX_CODE_TRIES} tries`);
    this.name = "NoFreeCodeError";
  }
}

/**
 * Creates the booking and its pending delivery. Repeating a reservation returns
 * the first booking and never starts a second delivery.
 */
export async function createBooking(
  store: Store,
  { reservationId, guest }: BookingInput,
  newCode: () => string = generateCode,
): Promise<BookingResult> {
  for (let i = 0; i < MAX_CODE_TRIES; i++) {
    const record = newRecord(newCode(), reservationId, guest);
    const result = await store.createBooking(record.booking, record.delivery);

    if (result.outcome === "created") return { outcome: "created", record };
    if (result.outcome === "existing") {
      return sameContact(result.record.booking.guest, guest) ? result : { outcome: "guest_mismatch" };
    }
  }
  throw new NoFreeCodeError();
}

/** Sent with the confirmation; only an ack carrying it counts. */
export function newAckToken(): string {
  return randomBytes(24).toString("base64url");
}

function newRecord(code: string, reservationId: string, guest: Contact): BookingRecord {
  const now = Date.now();
  const booking: Booking = { code, reservationId, guest, createdAt: now };
  const delivery: Delivery = {
    id: randomUUID(),
    code,
    reservationId,
    target: { ...guest },
    contactVersion: 1,
    status: "PENDING",
    attempts: 0,
    contactAttempts: 0,
    nextAttemptAt: now, // due right away
    leasedUntil: null,
    ackToken: newAckToken(),
    stuck: false,
    lastError: null,
    createdAt: now,
    deliveredAt: null,
  };
  return { booking, delivery };
}
