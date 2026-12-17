import type {
  AttemptResult,
  Booking,
  BookingRecord,
  CreateResult,
  Delivery,
  DeliveryStats,
  Store,
} from "./store.js";

/** Stored records are never modified in place, only replaced, so copies of the store can share them. */
export class MemoryStore implements Store {
  private readonly byCode = new Map<string, BookingRecord>();
  private readonly codeByReservation = new Map<string, string>();
  private readonly codeByDelivery = new Map<string, string>();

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

  async findDelivery(id: string): Promise<Delivery | undefined> {
    return structuredClone(this.recordOf(id)?.delivery);
  }

  async claimDue(clock: () => number, leaseMs: number, limit: number): Promise<Delivery[]> {
    const now = clock();
    const isRetry = (d: Delivery) => Number(d.attempts > 0);
    const isFree = (d: Delivery) => d.leasedUntil === null || d.leasedUntil <= now;
    return this.records()
      .filter(({ delivery: d }) => d.status === "PENDING" && d.nextAttemptAt <= now && isFree(d))
      // Retries to devices that hang can fill every slot; a new guest must not wait behind them.
      .sort(
        ({ delivery: a }, { delivery: b }) =>
          isRetry(a) - isRetry(b) || a.nextAttemptAt - b.nextAttemptAt,
      )
      .slice(0, limit)
      .map((record) =>
        this.update(record, { leasedUntil: now + leaseMs, attempts: record.delivery.attempts + 1 }),
      );
  }

  async finishAttempt(id: string, attempt: number, result: AttemptResult): Promise<boolean> {
    const record = this.recordOf(id);
    if (record?.delivery.status !== "PENDING" || record.delivery.attempts !== attempt) return false;
    this.update(record, { ...result, leasedUntil: null });
    return true;
  }

  async markDelivered(id: string, now: number): Promise<boolean> {
    const record = this.recordOf(id);
    if (record?.delivery.status !== "PENDING") return false;
    this.update(record, { status: "DELIVERED", deliveredAt: now, leasedUntil: null, stuck: false });
    return true;
  }

  async stats(): Promise<DeliveryStats> {
    const stats: DeliveryStats = { pending: 0, stuck: 0, delivered: 0, attempts: 0, timeToDeliveryMs: null };
    const times: number[] = [];
    for (const { delivery: d } of this.byCode.values()) {
      stats.attempts += d.attempts;
      if (d.stuck) stats.stuck++;
      if (d.deliveredAt === null) stats.pending++;
      else times.push(d.deliveredAt - d.createdAt);
    }
    stats.delivered = times.length;
    if (times.length > 0) {
      times.sort((a, b) => a - b);
      stats.timeToDeliveryMs = { median: times[Math.floor((times.length - 1) / 2)]!, max: times.at(-1)! };
    }
    return stats;
  }

  records(): BookingRecord[] {
    return [...this.byCode.values()];
  }

  private recordOf(deliveryId: string): BookingRecord | undefined {
    return this.byCode.get(this.codeByDelivery.get(deliveryId) ?? "");
  }

  private update(record: BookingRecord, changes: Partial<Delivery>): Delivery {
    const delivery = { ...record.delivery, ...changes };
    this.put({ booking: record.booking, delivery });
    return { ...delivery };
  }

  private put(record: BookingRecord): void {
    this.byCode.set(record.booking.code, record);
    this.codeByReservation.set(record.booking.reservationId, record.booking.code);
    this.codeByDelivery.set(record.delivery.id, record.booking.code);
  }
}
