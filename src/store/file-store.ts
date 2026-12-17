import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { MemoryStore } from "./memory-store.js";
import type { AttemptResult, Booking, BookingRecord, CreateResult, Delivery, Store } from "./store.js";

/**
 * Keeps everything in one JSON file. Made for a single server process.
 *
 * Each change is applied to a draft, the draft is saved, and only then does it
 * become the current state. If the save fails the draft is dropped, so memory
 * and file both stay as they were.
 */
export class FileStore implements Store {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly path: string,
    private current: MemoryStore,
  ) {}

  static async open(path: string): Promise<FileStore> {
    await mkdir(dirname(path), { recursive: true });
    return new FileStore(path, new MemoryStore(await load(path)));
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

  claimDue(now: number, leaseMs: number, limit: number): Promise<Delivery[]> {
    return this.change(
      (draft) => draft.claimDue(now, leaseMs, limit),
      (claimed) => claimed.length > 0,
    );
  }

  finishAttempt(id: string, attempt: number, result: AttemptResult): Promise<boolean> {
    return this.change((draft) => draft.finishAttempt(id, attempt, result), Boolean);
  }

  markDelivered(id: string, now: number): Promise<boolean> {
    return this.change((draft) => draft.markDelivered(id, now), Boolean);
  }

  /** Runs changes one at a time, and saves only those that changed something. */
  private change<T>(
    apply: (draft: MemoryStore) => Promise<T>,
    hasChanged: (result: T) => boolean,
  ): Promise<T> {
    const run = this.queue.then(async () => {
      const draft = new MemoryStore(this.current.records());
      const result = await apply(draft);
      if (hasChanged(result)) {
        await this.save(draft.records());
        this.current = draft;
      }
      return result;
    });
    this.queue = run.catch(() => {}); // the caller gets the error; the next change still runs
    return run;
  }

  // Written to a temp file, then renamed: a crash leaves the old file or the new one, never half of one.
  private async save(records: BookingRecord[]): Promise<void> {
    const temp = `${this.path}.tmp`;
    try {
      await writeFile(temp, JSON.stringify(records, null, 2), { flush: true });
      await rename(temp, this.path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }
}

async function load(path: string): Promise<BookingRecord[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; // first run
    throw error;
  }
  try {
    return JSON.parse(text) as BookingRecord[];
  } catch (cause) {
    // Starting empty would silently drop confirmations that are still pending.
    throw new Error(`${path} is not valid JSON; refusing to start without its bookings`, { cause });
  }
}
