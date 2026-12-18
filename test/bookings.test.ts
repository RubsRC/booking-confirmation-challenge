import { beforeEach, describe, expect, test } from "vitest";
import { createBooking, NoFreeCodeError } from "../src/bookings.js";
import type { Store } from "../src/store/store.js";
import { email, stores } from "./stores.js";

/** Returns the given codes in order, then keeps repeating the last one. */
const codesInOrder = (...codes: string[]) => () => (codes.length > 1 ? codes.shift()! : codes[0]!);

describe.each(stores)("bookings on %s", (_name, openStore) => {
  let store: Store;
  beforeEach(async () => {
    store = await openStore();
  });

  test("saves the booking together with a pending delivery [R4]", async () => {
    await createBooking(store, { reservationId: "R1", guest: email("ana@example.com") }, () => "aaaaa");

    const saved = await store.findByCode("aaaaa");
    expect(saved?.booking).toMatchObject({ reservationId: "R1", guest: email("ana@example.com") });
    expect(saved?.delivery).toMatchObject({ code: "aaaaa", status: "PENDING", attempts: 0 });
  });

  test("a taken code is replaced and the first booking is untouched [R3]", async () => {
    await createBooking(store, { reservationId: "R1", guest: email("ana@example.com") }, () => "aaaaa");
    await createBooking(store, { reservationId: "R2", guest: email("bob@example.com") }, codesInOrder("aaaaa", "aaaaa", "bbbbb"));

    expect((await store.findByCode("aaaaa"))?.booking.reservationId).toBe("R1");
    expect((await store.findByCode("bbbbb"))?.booking.reservationId).toBe("R2");
  });

  test("gives up with an error when no free code is found, and saves nothing [R3]", async () => {
    await createBooking(store, { reservationId: "R1", guest: email("ana@example.com") }, () => "aaaaa");
    await expect(
      createBooking(store, { reservationId: "R2", guest: email("bob@example.com") }, () => "aaaaa"),
    ).rejects.toThrow(NoFreeCodeError);

    // R2 was not half-saved: it can still be created.
    const retry = await createBooking(store, { reservationId: "R2", guest: email("bob@example.com") }, () => "bbbbb");
    expect(retry.outcome).toBe("created");
  });

  test("100 concurrent bookings get 100 distinct codes, even with forced collisions [R3]", async () => {
    let n = 0;
    const everyCodeTwice = () => String(Math.floor(n++ / 2)).padStart(5, "0");

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        createBooking(store, { reservationId: `R${i}`, guest: email("ana@example.com") }, everyCodeTwice),
      ),
    );

    const codes = results.map((r) => (r.outcome === "created" ? r.record.booking.code : r.outcome));
    expect(new Set(codes).size).toBe(100);
    expect(n).toBeGreaterThan(100); // collisions really happened
  });

  test("concurrent repeats of one reservation create one booking and one delivery [R9]", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => createBooking(store, { reservationId: "R1", guest: email("ana@example.com") })),
    );

    expect(results.filter((r) => r.outcome === "created")).toHaveLength(1);
    const deliveryIds = results.map((r) => ("record" in r ? r.record.delivery.id : r.outcome));
    expect(new Set(deliveryIds).size).toBe(1);
  });

  test("the same reservation with a different guest is refused [R1]", async () => {
    await createBooking(store, { reservationId: "R1", guest: email("ana@example.com") });
    const result = await createBooking(store, { reservationId: "R1", guest: email("bob@example.com") });
    expect(result).toEqual({ outcome: "guest_mismatch" });
  });

  test("changing a returned record does not change the stored one", async () => {
    await createBooking(store, { reservationId: "R1", guest: email("ana@example.com") }, () => "aaaaa");
    (await store.findByCode("aaaaa"))!.delivery.status = "DELIVERED";
    expect((await store.findByCode("aaaaa"))?.delivery.status).toBe("PENDING");
  });
});
