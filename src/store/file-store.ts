import { readJsonList, serialQueue, writeJsonList } from "../json-file.js";
import { MemoryStore } from "./memory-store.js";
import type {
  AttemptResult,
  Booking,
  BookingRecord,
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
      (r) => typeof r?.booking?.code === "string" && typeof r.delivery?.id === "string",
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

  finishAttempt(id: string, attempt: number, result: AttemptResult): Promise<boolean> {
    return this.change((draft) => draft.finishAttempt(id, attempt, result), Boolean);
  }

  markDelivered(id: string, now: number): Promise<boolean> {
    return this.change((draft) => draft.markDelivered(id, now), Boolean);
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
