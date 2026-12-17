import type { Booking, BookingRecord, CreateResult, Delivery, Store } from "./store.js";

/** Stored records are never modified in place, only replaced, so copies of the store can share them. */
export class MemoryStore implements Store {
  private readonly byCode = new Map<string, BookingRecord>();
  private readonly codeByReservation = new Map<string, string>();

  constructor(records: Iterable<BookingRecord> = []) {
    for (const record of records) this.put(record);
  }

  // Atomic because there is no `await` between the checks and the writes:
  // no other request can run in the middle.
  async createBooking(booking: Booking, delivery: Delivery): Promise<CreateResult> {
    const existingCode = this.codeByReservation.get(booking.reservationId);
    if (existingCode !== undefined) {
      return { outcome: "existing", record: structuredClone(this.byCode.get(existingCode)!) };
    }
    if (this.byCode.has(booking.code)) return { outcome: "code_taken" };

    this.put(structuredClone({ booking, delivery }));
    return { outcome: "created" };
  }

  // Copies go in and out, so callers can't change stored data by accident.
  async findByCode(code: string): Promise<BookingRecord | undefined> {
    return structuredClone(this.byCode.get(code));
  }

  records(): BookingRecord[] {
    return [...this.byCode.values()];
  }

  private put(record: BookingRecord): void {
    this.byCode.set(record.booking.code, record);
    this.codeByReservation.set(record.booking.reservationId, record.booking.code);
  }
}
