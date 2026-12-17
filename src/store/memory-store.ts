import type { Booking, BookingRecord, CreateResult, Delivery, Store } from "./store.js";

export class MemoryStore implements Store {
  private readonly byCode = new Map<string, BookingRecord>();
  private readonly codeByReservation = new Map<string, string>();

  // Atomic because there is no `await` between the checks and the writes:
  // no other request can run in the middle.
  async createBooking(booking: Booking, delivery: Delivery): Promise<CreateResult> {
    const existingCode = this.codeByReservation.get(booking.reservationId);
    if (existingCode !== undefined) {
      return { outcome: "existing", record: structuredClone(this.byCode.get(existingCode)!) };
    }
    if (this.byCode.has(booking.code)) return { outcome: "code_taken" };

    this.byCode.set(booking.code, structuredClone({ booking, delivery }));
    this.codeByReservation.set(booking.reservationId, booking.code);
    return { outcome: "created" };
  }

  // Copies go in and out, so callers can't change stored data by accident.
  async findByCode(code: string): Promise<BookingRecord | undefined> {
    return structuredClone(this.byCode.get(code));
  }
}
