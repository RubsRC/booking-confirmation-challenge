import { beforeEach, describe, expect, test } from "vitest";
import { createBooking } from "../src/bookings.js";
import type { Delivery, Store } from "../src/store/store.js";
import { email, sms, stores } from "./stores.js";

const LEASE = 5_000;
const retryAt = (nextAttemptAt: number) => ({ nextAttemptAt, lastError: "offline", stuck: false });

describe.each(stores)("deliveries on %s", (_name, openStore) => {
  let store: Store;
  let id: string;
  let token: string;
  let due: number; // when the first attempt is due

  async function book(reservationId: string): Promise<Delivery> {
    const result = await createBooking(store, { reservationId, guest: email("ana@example.com") });
    if (result.outcome !== "created") throw new Error(result.outcome);
    return result.record.delivery;
  }

  beforeEach(async () => {
    store = await openStore();
    ({ id, ackToken: token, nextAttemptAt: due } = await book("R1"));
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
    expect(await store.finishAttempt(id, 1, 1, retryAt(due + 1_000))).toBe(true);

    expect(await store.findDelivery(id)).toMatchObject({ status: "PENDING", lastError: "offline" });
    expect(await store.claimDue(() => due + 999, LEASE, 10)).toEqual([]);
    expect(await store.claimDue(() => due + 1_000, LEASE, 10)).toMatchObject([{ id, attempts: 2 }]);
  });

  test("a worker whose lease expired cannot release the newer attempt's lease [R9]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    const [second] = await store.claimDue(() => due + LEASE, LEASE, 10);

    expect(await store.finishAttempt(id, 1, 1, retryAt(due))).toBe(false);
    expect(await store.findDelivery(id)).toEqual(second);
  });

  test("an ack during an attempt wins: no retry is scheduled [R7, R9]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    expect(await store.markDelivered(id, token, due + 50)).toBe("delivered");
    expect(await store.finishAttempt(id, 1, 1, retryAt(due + 1_000))).toBe(false);

    expect(await store.findDelivery(id)).toMatchObject({ status: "DELIVERED", deliveredAt: due + 50 });
    expect(await store.claimDue(() => due + 1_000_000, LEASE, 10)).toEqual([]);
  });

  test("a repeated ack keeps the first delivery time [R7]", async () => {
    await store.markDelivered(id, token, due + 50);
    expect(await store.markDelivered(id, token, due + 900)).toBe("already_delivered");
    expect(await store.findDelivery(id)).toMatchObject({ deliveredAt: due + 50 });
  });

  test("claims the longest-waiting deliveries first, up to the limit [R8]", async () => {
    const second = await book("R2");
    await store.claimDue(() => Date.now() + 1, LEASE, 10);
    await store.finishAttempt(id, 1, 1, retryAt(due + 2_000));
    await store.finishAttempt(second.id, 1, 1, retryAt(due + 1_000));

    expect(await store.claimDue(() => due + 3_000, LEASE, 1)).toMatchObject([{ id: second.id }]);
  });

  test("a first attempt goes before retries that have waited longer [R8]", async () => {
    await store.claimDue(() => due, LEASE, 10);
    await store.finishAttempt(id, 1, 1, retryAt(due - 60_000));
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
    await store.finishAttempt(id, 1, 1, { ...retryAt(due + 1_000), stuck: true });
    await store.markDelivered(second.id, second.ackToken, second.createdAt + 100);
    await store.markDelivered(third.id, third.ackToken, third.createdAt + 900);
    expect(await store.stats()).toEqual({
      pending: 1,
      stuck: 1,
      delivered: 2,
      attempts: 3,
      timeToDeliveryMs: { median: 100, max: 900 },
    });

    await store.markDelivered(id, token, due + 5_000); // delivered at last, so no longer stuck
    expect(await store.stats()).toMatchObject({ pending: 0, stuck: 0, delivered: 3 });
  });

  test("unknown ids change nothing", async () => {
    expect(await store.findDelivery("nope")).toBeUndefined();
    expect(await store.markDelivered("nope", token, due)).toBe("not_found");
    expect(await store.finishAttempt("nope", 1, 1, retryAt(due))).toBe(false);
  });
});

describe.each(stores)("contact changes on %s", (_name, openStore) => {
  const ana = email("ana@example.com");
  const bob = sms("+525512345678");
  const cid = email("cid@example.com");
  let store: Store;
  let first: Delivery; // as booked: contact version 1, nothing sent yet
  let id: string;
  let now: number;

  const change = async (contact = bob, token = "bob-token") =>
    (await store.changeContact("R1", contact, token, now)).outcome;
  const claim = async (at = now) => (await store.claimDue(() => at, LEASE, 10))[0]!;
  const current = async () => (await store.findDelivery(id))!;

  beforeEach(async () => {
    store = await openStore();
    const result = await createBooking(store, { reservationId: "R1", guest: ana });
    if (result.outcome !== "created") throw new Error(result.outcome);
    first = result.record.delivery;
    id = first.id;
    now = first.nextAttemptAt;
  });

  test("points the delivery at the new contact, due now, keeping the attempt history [R17, R18]", async () => {
    await claim();
    await store.finishAttempt(id, 1, 1, { nextAttemptAt: now + 60_000, lastError: "offline", stuck: true });
    await claim(now + 60_000); // a second attempt to ana, still in flight

    now += 61_000;
    expect(await change()).toBe("changed");
    expect(await current()).toEqual({
      ...first,
      target: bob,
      contactVersion: 2,
      ackToken: "bob-token",
      attempts: 2, // the history is kept
      contactAttempts: 0, // the backoff starts again for bob
      nextAttemptAt: now,
      leasedUntil: null,
      stuck: false,
      lastError: null,
    });
    expect(await claim()).toMatchObject({ target: bob, contactVersion: 2, attempts: 3, contactAttempts: 1 });
  });

  test("a late attempt to the old contact can't push back the new contact's first send [R18, R20]", async () => {
    await claim(); // attempt 1 to ana, in flight
    await change();
    const changed = await current();

    expect(await store.finishAttempt(id, 1, 1, retryAt(now + 60_000))).toBe(false);
    expect(await current()).toEqual(changed);
    expect(await claim()).toMatchObject({ target: bob, attempts: 2 });
  });

  test("an old attempt that finishes after the new contact's count reaches its number changes nothing [R20]", async () => {
    // Two attempts to ana; the second is in flight when the contact changes.
    await claim();
    await store.finishAttempt(id, 1, 1, retryAt(now));
    const toAna = await claim();
    expect(toAna).toMatchObject({ attempts: 2, contactAttempts: 2, contactVersion: 1 });
    await change();

    // Two attempts to bob, so bob's count reaches 2 as well.
    await claim();
    await store.finishAttempt(id, 3, 2, retryAt(now));
    const toBob = await claim();
    expect(toBob).toMatchObject({ attempts: 4, contactAttempts: 2, contactVersion: 2 });

    expect(await store.finishAttempt(id, toAna.attempts, toAna.contactVersion, retryAt(now + 60_000))).toBe(false);
    expect(await current()).toEqual(toBob);
    expect(await store.finishAttempt(id, toBob.attempts, toBob.contactVersion, retryAt(now + 1_000))).toBe(true);
  });

  test("an ack with the old contact's token doesn't count; the new one does [R19]", async () => {
    await change();
    expect(await store.markDelivered(id, first.ackToken, now)).toBe("wrong_token");
    expect(await current()).toMatchObject({ status: "PENDING", target: bob });
    expect(await store.markDelivered(id, "bob-token", now)).toBe("delivered");
  });

  test("an old-contact ack that races the change is checked against the token after it [R19]", async () => {
    const [changed, acked] = await Promise.all([change(), store.markDelivered(id, first.ackToken, now)]);
    expect([changed, acked]).toEqual(["changed", "wrong_token"]);
    expect((await current()).status).toBe("PENDING");
  });

  test("the same contact again changes nothing, before or after the ack [R17]", async () => {
    await change();
    const before = await current();
    expect(await store.changeContact("R1", bob, "another-token", now)).toEqual({
      outcome: "unchanged",
      status: "PENDING",
    });
    expect(await current()).toEqual(before);

    await store.markDelivered(id, "bob-token", now);
    expect(await store.changeContact("R1", bob, "another-token", now)).toEqual({
      outcome: "unchanged",
      status: "DELIVERED",
    });
  });

  test("after the ack it is too late to change [R17]", async () => {
    await store.markDelivered(id, first.ackToken, now);
    const delivered = await current();
    expect(await change()).toBe("delivered");
    expect(await current()).toEqual(delivered);
  });

  test("an unknown reservation changes nothing [R17]", async () => {
    expect(await store.changeContact("nope", bob, "t", now)).toEqual({ outcome: "not_found" });
  });

  test("A → B → A goes back to A with a token neither earlier copy had [R19, R20]", async () => {
    await change(bob, "bob-token");
    expect(await change(ana, "ana-again")).toBe("changed");
    expect(await current()).toMatchObject({ target: ana, contactVersion: 3, ackToken: "ana-again" });
    expect(await store.markDelivered(id, first.ackToken, now)).toBe("wrong_token");
  });

  test("two changes at once: the last one wins, and there is still one delivery [R20]", async () => {
    expect(await Promise.all([change(bob, "bob-token"), change(cid, "cid-token")])).toEqual(["changed", "changed"]);
    expect(await current()).toMatchObject({ target: cid, contactVersion: 3, ackToken: "cid-token" });
    expect(await store.stats()).toMatchObject({ pending: 1 });
    expect(await store.claimDue(() => now, LEASE, 10)).toHaveLength(1);
  });

  test("a first attempt to a changed contact goes before retries that have waited longer [R18]", async () => {
    const other = await createBooking(store, { reservationId: "R2", guest: cid });
    if (other.outcome !== "created") throw new Error(other.outcome);
    expect(await store.claimDue(() => Date.now() + 1, LEASE, 10)).toHaveLength(2);
    await store.finishAttempt(other.record.delivery.id, 1, 1, retryAt(now - 60_000));
    await store.finishAttempt(id, 1, 1, retryAt(now + 5_000));
    now += 5_000;
    await change();

    expect(await store.claimDue(() => now, LEASE, 1)).toMatchObject([{ id, target: bob }]);
  });
});
