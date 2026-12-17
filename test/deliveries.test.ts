import { beforeEach, describe, expect, test } from "vitest";
import { createBooking } from "../src/bookings.js";
import type { Delivery, Store } from "../src/store/store.js";
import { stores } from "./stores.js";

const LEASE = 5_000;
const retryAt = (nextAttemptAt: number) => ({ nextAttemptAt, lastError: "offline", stuck: false });

describe.each(stores)("deliveries on %s", (_name, openStore) => {
  let store: Store;
  let id: string;
  let due: number; // when the first attempt is due

  async function book(reservationId: string): Promise<Delivery> {
    const result = await createBooking(store, { reservationId, guest: "ana" });
    if (result.outcome !== "created") throw new Error(result.outcome);
    return result.record.delivery;
  }

  beforeEach(async () => {
    store = await openStore();
    ({ id, nextAttemptAt: due } = await book("R1"));
  });

  test("a new delivery can be claimed right away, but not before it is due [R8]", async () => {
    expect(await store.claimDue(() => due - 1, LEASE, 10)).toEqual([]);
    const [claimed] = await store.claimDue(() => due, LEASE, 10);
    expect(claimed).toMatchObject({ id, attempts: 1, leasedUntil: due + LEASE });
    expect(await store.findDelivery(id)).toEqual(claimed);
  });

  test("concurrent workers never claim the same delivery [R9]", async () => {
    await book("R2");
    const later = Date.now() + 1;
    const claims = await Promise.all(Array.from({ length: 10 }, () => store.claimDue(() => later, LEASE, 10)));
    expect(claims.flat()).toHaveLength(2);
    expect(new Set(claims.flat().map((d) => d.id)).size).toBe(2);
  });

  test("an expired lease can be claimed again, so a dead worker blocks nothing [R8]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    expect(await store.claimDue(() => due + LEASE - 1, LEASE, 10)).toEqual([]);
    expect(await store.claimDue(() => due + LEASE, LEASE, 10)).toMatchObject([{ id, attempts: 2 }]);
  });

  test("after an attempt without an ack, it comes back at the scheduled time [R7, R8]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    expect(await store.finishAttempt(id, 1, retryAt(due + 1_000))).toBe(true);

    expect(await store.findDelivery(id)).toMatchObject({ status: "PENDING", lastError: "offline" });
    expect(await store.claimDue(() => due + 999, LEASE, 10)).toEqual([]);
    expect(await store.claimDue(() => due + 1_000, LEASE, 10)).toMatchObject([{ id, attempts: 2 }]);
  });

  test("a worker whose lease expired cannot release the newer attempt's lease [R9]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    const [second] = await store.claimDue(() => due + LEASE, LEASE, 10);

    expect(await store.finishAttempt(id, 1, retryAt(due))).toBe(false);
    expect(await store.findDelivery(id)).toEqual(second);
  });

  test("an ack during an attempt wins: no retry is scheduled [R7, R9]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    expect(await store.markDelivered(id, due + 50)).toBe(true);
    expect(await store.finishAttempt(id, 1, retryAt(due + 1_000))).toBe(false);

    expect(await store.findDelivery(id)).toMatchObject({ status: "DELIVERED", deliveredAt: due + 50 });
    expect(await store.claimDue(() => due + 1_000_000, LEASE, 10)).toEqual([]);
  });

  test("a repeated ack keeps the first delivery time [R7]", async () => {
    await store.markDelivered(id, due + 50);
    expect(await store.markDelivered(id, due + 900)).toBe(false);
    expect(await store.findDelivery(id)).toMatchObject({ deliveredAt: due + 50 });
  });

  test("claims the longest-waiting deliveries first, up to the limit [R8]", async () => {
    const second = await book("R2");
    await store.claimDue(() => Date.now() + 1, LEASE, 10);
    await store.finishAttempt(id, 1, retryAt(due + 2_000));
    await store.finishAttempt(second.id, 1, retryAt(due + 1_000));

    expect(await store.claimDue(() => due + 3_000, LEASE, 1)).toMatchObject([{ id: second.id }]);
  });

  test("a first attempt goes before retries that have waited longer [R8]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    await store.finishAttempt(id, 1, retryAt(due - 60_000));
    const fresh = await book("R2");

    const later = () => Date.now() + 1;
    expect(await store.claimDue(later, LEASE, 1)).toMatchObject([{ id: fresh.id }]);
    expect(await store.claimDue(later, LEASE, 1)).toMatchObject([{ id }]);
  });

  test("stats count pending, stuck and delivered, and time from booking to ack", async () => {
    const none = { pending: 0, stuck: 0, delivered: 0, attempts: 0, timeToDeliveryMs: null };
    expect(await (await openStore()).stats()).toEqual(none);
    expect(await store.stats()).toEqual({ ...none, pending: 1 });

    const [second, third] = [await book("R2"), await book("R3")];
    await store.claimDue(() => Date.now() + 1, LEASE, 10);
    await store.finishAttempt(id, 1, { ...retryAt(due + 1_000), stuck: true });
    await store.markDelivered(second.id, second.createdAt + 100);
    await store.markDelivered(third.id, third.createdAt + 900);
    expect(await store.stats()).toEqual({
      pending: 1,
      stuck: 1,
      delivered: 2,
      attempts: 3,
      timeToDeliveryMs: { median: 100, max: 900 },
    });

    await store.markDelivered(id, due + 5_000); // delivered at last, so no longer stuck
    expect(await store.stats()).toMatchObject({ pending: 0, stuck: 0, delivered: 3 });
  });

  test("unknown ids change nothing", async () => {
    expect(await store.findDelivery("nope")).toBeUndefined();
    expect(await store.markDelivered("nope", due)).toBe(false);
    expect(await store.finishAttempt("nope", 1, retryAt(due))).toBe(false);
  });
});
