import { readJsonList, serialQueue, writeJsonList } from "../json-file.js";
import { MemoryStore } from "./memory-store.js";
import type { Contact } from "../contact.js";
import type {
  AckResult,
  AttemptResult,
  Booking,
  BookingRecord,
  ContactChangeResult,
  CreateResult,
  Delivery,
  DeliveryStats,
  Store,
} from "./store.js";

/**
 * Keeps everything in one JSON file. Made for a single server process.
 *
 * Each change is applied to a draft, the draft is saved, and only then does it
 * become the current state. If the save fails the draft is dropped, so memory
 * and file both stay as they were.
 */
export class FileStore implements Store {
  private readonly inOrder = serialQueue();

  private constructor(
    private readonly path: string,
    private current: MemoryStore,
  ) {}

  static async open(path: string): Promise<FileStore> {
    const records = await readJsonList<BookingRecord>(
      path,
      // Files from before contacts had a channel hold the contact as text: refused, not misread.
      (r) =>
        typeof r?.booking?.code === "string" &&
        typeof r.booking.guest?.channel === "string" &&
        typeof r.delivery?.id === "string" &&
        typeof r.delivery.target?.channel === "string" &&
        typeof r.delivery.contactVersion === "number",
    );
    return new FileStore(path, new MemoryStore(records));
  }

  createBooking(booking: Booking, delivery: Delivery): Promise<CreateResult> {
    return this.change(
      (draft) => draft.createBooking(booking, delivery),
      (result) => result.outcome === "created",
    );
  }

  findByCode(code: string): Promise<BookingRecord | undefined> {
    return this.current.findByCode(code);
  }

  findDelivery(id: string): Promise<Delivery | undefined> {
    return this.current.findDelivery(id);
  }

  claimDue(clock: () => number, leaseMs: number, limit: number): Promise<Delivery[]> {
    return this.change(
      (draft) => draft.claimDue(clock, leaseMs, limit),
      (claimed) => claimed.length > 0,
    );
  }

  finishAttempt(
    id: string,
    attempt: number,
    contactVersion: number,
    result: AttemptResult,
  ): Promise<boolean> {
    return this.change((draft) => draft.finishAttempt(id, attempt, contactVersion, result), Boolean);
  }

  changeContact(
    reservationId: string,
    contact: Contact,
    ackToken: string,
    now: number,
  ): Promise<ContactChangeResult> {
    return this.change(
      (draft) => draft.changeContact(reservationId, contact, ackToken, now),
      (result) => result.outcome === "changed",
    );
  }

  markDelivered(id: string, ackToken: string, now: number): Promise<AckResult> {
    return this.change(
      (draft) => draft.markDelivered(id, ackToken, now),
      (result) => result === "delivered",
    );
  }

  stats(): Promise<DeliveryStats> {
    return this.current.stats();
  }

  /** Runs changes one at a time, and saves only those that changed something. */
  private change<T>(
    apply: (draft: MemoryStore) => Promise<T>,
    hasChanged: (result: T) => boolean,
  ): Promise<T> {
    return this.inOrder(async () => {
      const draft = new MemoryStore(this.current.records());
      const result = await apply(draft);
      if (hasChanged(result)) {
        await writeJsonList(this.path, draft.records());
        this.current = draft;
      }
      return result;
    });
  }
}
