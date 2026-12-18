import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { MemoryStore } from "../src/store/memory-store.js";

let store: MemoryStore;
let server: Server;
let baseUrl: string;

beforeEach(async () => {
  store = new MemoryStore();
  server = createApp(store).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((resolve) => server.close(resolve));
});

const ana = { reservationId: "R123", guest: "ana@example.com" };

function post(body: unknown): Promise<Response> {
  return fetch(`${baseUrl}/bookings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** The API never reveals the code, so tests read it from the store. */
const savedCodes = () => store.records().map((r) => r.booking.code);

describe("POST /bookings", () => {
  test("creates a booking without revealing the code, also when repeated [R1, R6, R9]", async () => {
    const first = await post(ana);
    const repeat = await post(ana);
    expect([first.status, repeat.status]).toEqual([201, 200]);

    // An exact match, so any extra field such as the code would fail.
    const expected = { reservationId: "R123", status: "PENDING_DELIVERY" };
    expect(await first.json()).toEqual(expected);
    expect(await repeat.json()).toEqual(expected);
    expect(savedCodes()).toHaveLength(1);
  });

  test("refuses the same reservation for a different guest [R1]", async () => {
    await post(ana);
    const res = await post({ ...ana, guest: "bob@example.com" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "reservation_conflict" });
  });

  test.each([
    ["missing guest", { reservationId: "R1" }],
    ["missing reservationId", { guest: "ana@example.com" }],
    ["empty guest", { reservationId: "R1", guest: "" }],
    ["blank reservationId", { reservationId: "   ", guest: "ana@example.com" }],
    ["number as reservationId", { reservationId: 0, guest: "ana@example.com" }],
    ["guest neither email nor phone [R15]", { reservationId: "R1", guest: "ana" }],
    ["phone not in E.164 [R15]", { reservationId: "R1", guest: "55 1234 5678" }],
    ["an array", []],
    ["malformed JSON", "{bad"],
    ["an empty body", ""],
  ])("returns a JSON 400 and saves nothing: %s [R1]", async (_case, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
    expect(savedCodes()).toEqual([]);
  });

  test("returns a 400 when the body is not JSON [R1]", async () => {
    const res = await fetch(`${baseUrl}/bookings`, { method: "POST", body: "reservationId=R1" });
    expect(res.status).toBe(400);
  });

  test("returns a 503 when no code is free [R3]", async () => {
    vi.spyOn(store, "createBooking").mockResolvedValue({ outcome: "code_taken" });
    const res = await post(ana);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "no_free_code" });
  });

  test("returns a 500 without internal details when the save fails [R4]", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "createBooking").mockRejectedValue(new Error("ENOSPC: disk full"));
    const res = await post(ana);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_error" });
  });
});

describe("GET /:code", () => {
  test("returns the booking with a masked contact and no secrets [R5]", async () => {
    await post(ana);
    const [code] = savedCodes();

    const res = await fetch(`${baseUrl}/${code}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      confirmationCode: code,
      reservationId: "R123",
      guest: "a**@example.com",
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
      delivery: { status: "PENDING", deliveredAt: null },
    });
  });

  test.each([
    ["ana@example.com", "a**@example.com"],
    ["a@example.com", "***@example.com"],
    ["+525512345678", "+52****78"],
  ])("masks the contact %s as %s [R5, R15]", async (guest, masked) => {
    await post({ reservationId: "R1", guest });
    const details = await (await fetch(`${baseUrl}/${savedCodes()[0]}`)).json();
    expect(details).toMatchObject({ guest: masked });
  });

  test("ignores case [R5]", async () => {
    const phone = { channel: "sms", to: "+525512345678" } as const;
    await store.createBooking(
      { code: "a2b34", reservationId: "R1", guest: phone, createdAt: 0 },
      {
        id: "d1", code: "a2b34", reservationId: "R1", target: phone, contactVersion: 1,
        status: "PENDING", attempts: 0, contactAttempts: 0, nextAttemptAt: 0, leasedUntil: null,
        ackToken: "t", stuck: false, lastError: null, createdAt: 0, deliveredAt: null,
      },
    );
    const res = await fetch(`${baseUrl}/A2B34`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reservationId: "R1", guest: "+52****78" });
  });

  test.each(["zzzzz", "abcd", "abcdef", "ab-12", "%E2%82%AC1234", "no/such/route"])(
    "returns a JSON 404: /%s [R5]",
    async (path) => {
      const res = await fetch(`${baseUrl}/${path}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    },
  );
});

describe("POST /deliveries/:id/ack", () => {
  const ack = (id: string, body: unknown) =>
    fetch(`${baseUrl}/deliveries/${id}/ack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  test("marks the delivery as delivered, and can be repeated [R7]", async () => {
    await post(ana);
    const { booking, delivery } = store.records()[0]!;

    expect((await ack(delivery.id, { token: delivery.ackToken })).status).toBe(204);
    const first = await store.findDelivery(delivery.id);
    expect((await ack(delivery.id, { token: delivery.ackToken })).status).toBe(204);
    expect(await store.findDelivery(delivery.id)).toEqual(first);

    const details = await (await fetch(`${baseUrl}/${booking.code}`)).json();
    expect(details).toMatchObject({ delivery: { status: "DELIVERED", deliveredAt: expect.any(String) } });
    expect(await (await post(ana)).json()).toEqual({ reservationId: "R123", status: "DELIVERED" });
  });

  test.each([[{ token: "wrong" }], [{ token: "" }], [{ token: 5 }], [{}]])(
    "refuses a wrong or missing token: %j [R7]",
    async (body) => {
      await post(ana);
      const { delivery } = store.records()[0]!;
      expect((await ack(delivery.id, body)).status).toBe(401);
      expect((await store.findDelivery(delivery.id))?.status).toBe("PENDING");
    },
  );

  test("returns a 404 for an unknown delivery [R7]", async () => {
    expect((await ack("nope", { token: "t" })).status).toBe(404);
  });
});

test("GET /health reports delivery counts and no guest data", async () => {
  await post(ana);
  const res = await fetch(`${baseUrl}/health`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    status: "ok",
    deliveries: { pending: 1, stuck: 0, delivered: 0, attempts: 0, timeToDeliveryMs: null },
  });
});

describe("guessing codes", () => {
  const get = (code: string) => fetch(`${baseUrl}/${code}`);

  test("20 unknown codes in a minute, then 429, even for parallel requests and real codes [R5]", async () => {
    await post(ana);
    const [code] = savedCodes();

    const guesses = await Promise.all(Array.from({ length: 50 }, () => get("zzzzz")));
    expect(guesses.filter((r) => r.status === 404)).toHaveLength(20);
    const refused = guesses.filter((r) => r.status === 429);
    expect(refused).toHaveLength(30);
    expect(Number(refused[0]!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await refused[0]!.json()).toEqual({ error: "too_many_unknown_codes" });

    expect((await get(code!)).status).toBe(429); // a blocked client can't confirm a lucky guess
    expect((await post({ ...ana, reservationId: "R2" })).status).toBe(201); // the rest still works
    expect((await get("health")).status).toBe(200);
  });

  test("real codes and impossible codes don't count [R5]", async () => {
    await post(ana);
    const [code] = savedCodes();
    for (let i = 0; i < 30; i++) {
      expect((await get(code!)).status).toBe(200);
      expect((await get("favicon.ico")).status).toBe(404);
    }
    expect((await get("zzzzz")).status).toBe(404);
  });
});

describe("PUT /bookings/:reservationId/contact", () => {
  const bob = "+525512345678";
  const put = (reservationId: string, body: unknown) =>
    fetch(`${baseUrl}/bookings/${encodeURIComponent(reservationId)}/contact`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const ack = (id: string, token: string) =>
    fetch(`${baseUrl}/deliveries/${id}/ack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
  const record = () => store.records()[0]!;

  test("sends to the new contact from now on, without revealing the code [R17, R18]", async () => {
    await post(ana);
    const before = record().delivery;

    const res = await put("R123", { guest: bob });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reservationId: "R123", status: "PENDING_DELIVERY" });

    const after = record().delivery;
    expect(after).toMatchObject({ target: { channel: "sms", to: bob }, contactVersion: 2, contactAttempts: 0 });
    expect(after.ackToken).not.toBe(before.ackToken);
    const details = await (await fetch(`${baseUrl}/${record().booking.code}`)).json();
    expect(details).toMatchObject({ guest: "+52****78" });
  });

  test("an ack from the old contact is refused; the new contact's counts [R19]", async () => {
    await post(ana);
    const old = record().delivery;
    await put("R123", { guest: bob });

    expect((await ack(old.id, old.ackToken)).status).toBe(401);
    expect(record().delivery.status).toBe("PENDING");
    expect((await ack(old.id, record().delivery.ackToken)).status).toBe(204);
    expect(record().delivery.status).toBe("DELIVERED");
  });

  test("the same contact again changes nothing, also after the ack [R17]", async () => {
    await post(ana);
    await put("R123", { guest: bob });
    const changed = record();

    const again = await put("R123", { guest: bob });
    expect([again.status, await again.json()]).toEqual([200, { reservationId: "R123", status: "PENDING_DELIVERY" }]);
    expect(record()).toEqual(changed);

    await ack(changed.delivery.id, changed.delivery.ackToken);
    const late = await put("R123", { guest: bob });
    expect([late.status, await late.json()]).toEqual([200, { reservationId: "R123", status: "DELIVERED" }]);
  });

  test("a different contact after the ack is refused [R17]", async () => {
    await post(ana);
    const { delivery } = record();
    await ack(delivery.id, delivery.ackToken);
    const delivered = record();

    const res = await put("R123", { guest: bob });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "already_delivered" });
    expect(record()).toEqual(delivered);
  });

  test("an unknown reservation returns a 404 [R17]", async () => {
    const res = await put("nope", { guest: bob });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  test.each([
    ["missing guest", {}],
    ["empty guest", { guest: "" }],
    ["a number", { guest: 5 }],
    ["neither email nor phone", { guest: "bob" }],
    ["malformed JSON", "{bad"],
  ])("returns a JSON 400 and changes nothing: %s [R17]", async (_case, body) => {
    await post(ana);
    const before = record();
    const res = await put("R123", body);
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
    expect(record()).toEqual(before);
  });

  test("returns a 500 without internal details when the save fails [R17]", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await post(ana);
    vi.spyOn(store, "changeContact").mockRejectedValue(new Error("ENOSPC: disk full"));
    const res = await put("R123", { guest: bob });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_error" });
  });
});

describe("POST /bookings after a contact change [R16]", () => {
  const put = (guest: string) =>
    fetch(`${baseUrl}/bookings/R123/contact`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ guest }),
    });

  test.each([
    ["the original contact", "ana@example.com"],
    ["the current contact", "+525512345678"],
  ])("a retry with %s returns 200 and changes nothing", async (_case, guest) => {
    await post(ana);
    await put("+525512345678");
    const changed = store.records();

    const res = await post({ reservationId: "R123", guest });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reservationId: "R123", status: "PENDING_DELIVERY" });
    expect(store.records()).toEqual(changed); // still the current contact, no second delivery
  });

  test("any other contact returns 409 and points to the PUT", async () => {
    await post(ana);
    await put("+525512345678");
    const changed = store.records();

    const res = await post({ reservationId: "R123", guest: "cid@example.com" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "reservation_conflict",
      message: expect.stringContaining("PUT /bookings/:reservationId/contact"),
    });
    expect(store.records()).toEqual(changed);
  });
});
