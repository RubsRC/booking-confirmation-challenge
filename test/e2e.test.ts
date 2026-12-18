import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express, { type Express } from "express";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { WebhookChannel } from "../src/channel.js";
import { createDevice, type Faults } from "../src/device/device.js";
import { Inbox } from "../src/device/inbox.js";
import { Dispatcher, type DispatcherOptions } from "../src/dispatcher.js";
import { FileStore } from "../src/store/file-store.js";
import type { BookingRecord } from "../src/store/store.js";

// The real server and the real device, over HTTP and with files, on faster timings.
const FAST = { pollMs: 10, baseDelayMs: 40, maxDelayMs: 80, sendTimeoutMs: 500, leaseMs: 1_000 };

let dir: string;
let faults: Faults;
let deviceLog: string[];
let cleanups: (() => Promise<unknown>)[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "e2e-"));
  faults = { offlineUntil: 0, unreachable: new Set(), dropRate: 0, ackLossRate: 0, latencyMs: 0 };
  deviceLog = [];
  cleanups = [];
});
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(dir, { recursive: true, force: true });
});

async function listen(app: Express, port = 0): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = app.listen(port);
  await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  cleanups.push(close);
  return { port: (server.address() as AddressInfo).port, close };
}

async function startApi(devicePort: number, port = 0, options: Partial<DispatcherOptions> = {}) {
  const store = await FileStore.open(join(dir, "bookings.json"));
  const api = await listen(createApp(store), port);
  const channel = new WebhookChannel(`http://localhost:${devicePort}`);
  const dispatcher = new Dispatcher(store, channel, { ...FAST, ...options });
  dispatcher.start();
  cleanups.push(() => dispatcher.stop());
  return { ...api, dispatcher };
}

async function startDevice(api: { port: number }, port = 0) {
  const inbox = await Inbox.open(join(dir, "inbox.json"));
  const log = deviceLog; // a slow device may outlive its test; it must not write to the next one's log
  return listen(
    createDevice(inbox, `http://localhost:${api.port}`, faults, (line) => log.push(line)),
    port,
  );
}

/** Each side needs the other's port, so a placeholder takes one first. */
async function startBoth(options?: Partial<DispatcherOptions>) {
  const placeholder = await listen(express());
  await placeholder.close();
  const api = await startApi(placeholder.port, 0, options);
  return { api, device: await startDevice(api, placeholder.port) };
}

async function book(api: { port: number }, reservationId = "R123") {
  const res = await fetch(`http://localhost:${api.port}/bookings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reservationId, guest: "ana@example.com" }),
  });
  return res.status;
}

const ANA = "ana@example.com";
const BOB = "+525512345678";
const CID = "cid@example.com";

async function changeTo(api: { port: number }, guest: string, reservationId = "R123") {
  const res = await fetch(`http://localhost:${api.port}/bookings/${reservationId}/contact`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ guest }),
  });
  return res.status;
}

async function saved(reservationId = "R123"): Promise<BookingRecord> {
  const records: BookingRecord[] = JSON.parse(await readFile(join(dir, "bookings.json"), "utf8"));
  return records.find((r) => r.booking.reservationId === reservationId)!;
}

const count = (text: string) => deviceLog.filter((line) => line.includes(text)).length;
const seen = (text: string, times = 1) =>
  vi.waitFor(() => expect(count(text)).toBeGreaterThanOrEqual(times), { timeout: 3_000 });

/** Waits for the delivery to be acknowledged, then checks nothing more is sent. */
async function expectDeliveredOnce(api: { port: number }) {
  await seen("sent");
  const code = /DISPLAYED (\w{5})/.exec(deviceLog.join("\n"))![1];
  const details = await (await fetch(`http://localhost:${api.port}/${code}`)).json();
  expect(details).toMatchObject({ reservationId: "R123", delivery: { status: "DELIVERED" } });

  const lines = deviceLog.length;
  await new Promise((resolve) => setTimeout(resolve, 200)); // several retry intervals
  expect(deviceLog).toHaveLength(lines);
  expect(count("DISPLAYED")).toBe(1);
}

test("the guest gets the confirmation and it is acknowledged [R6, R7]", async () => {
  const { api } = await startBoth();
  await book(api);
  await expectDeliveredOnce(api);
  expect(deviceLog).toHaveLength(2); // one display, one ack
});

test("repeating the POST sends nothing more, before or after delivery [R9]", async () => {
  faults.offlineUntil = Infinity;
  const { api } = await startBoth();
  expect([await book(api), await book(api), await book(api)]).toEqual([201, 200, 200]);
  await seen("offline");

  faults.offlineUntil = 0;
  await expectDeliveredOnce(api);
  expect(await book(api)).toBe(200);
  await expectDeliveredOnce(api);
});

test("100 bookings at once on a bad network: each is shown exactly once [R3, R8, R9]", async () => {
  faults.dropRate = 0.3;
  faults.ackLossRate = 0.3;
  const { api } = await startBoth();
  const reservations = Array.from({ length: 100 }, (_, i) => `R${i}`);
  const statuses = await Promise.all(reservations.map((r) => book(api, r)));
  expect(new Set(statuses)).toEqual(new Set([201]));

  const pending = async () => {
    const saved: BookingRecord[] = JSON.parse(await readFile(join(dir, "bookings.json"), "utf8"));
    return saved.filter(({ delivery }) => delivery.status === "PENDING").length;
  };
  await vi.waitFor(async () => expect(await pending()).toBe(0), { timeout: 15_000, interval: 100 });

  const shown = deviceLog.filter((line) => line.startsWith("DISPLAYED"));
  expect(new Set(shown.map((line) => line.split(" ")[1])).size).toBe(100); // distinct codes
  expect(shown.map((line) => /reservation (\w+)/.exec(line)![1]).sort()).toEqual(reservations.sort());
  expect(count("dropped")).toBeGreaterThan(0);
  expect(count("lost")).toBeGreaterThan(0);
}, 20_000);

test("device offline, then back online: shown once [R8, R9]", async () => {
  faults.offlineUntil = Infinity;
  const { api } = await startBoth();
  await book(api);
  await seen("offline", 3);
  expect(count("DISPLAYED")).toBe(0);

  faults.offlineUntil = 0;
  await expectDeliveredOnce(api);
});

test("ack lost: sent again and acked again, but not shown again [R7, R9]", async () => {
  faults.ackLossRate = 1;
  const { api } = await startBoth();
  await book(api);
  await seen("lost", 2);

  faults.ackLossRate = 0;
  await expectDeliveredOnce(api);
  expect(count("not shown again")).toBeGreaterThanOrEqual(2);
});

test("ack lost and the device restarts: still shown once [R9]", async () => {
  faults.ackLossRate = 1;
  const { api, device } = await startBoth();
  await book(api);
  await seen("lost");
  await device.close();

  faults.ackLossRate = 0;
  await startDevice(api, device.port);
  await expectDeliveredOnce(api);
});

test("the server restarts while the device is offline: delivery resumes [R4, R8, R9]", async () => {
  faults.offlineUntil = Infinity;
  const { api, device } = await startBoth();
  await book(api);
  await seen("offline", 2);
  await api.dispatcher.stop();
  await api.close();

  faults.offlineUntil = 0;
  const restarted = await startApi(device.port, api.port);
  await expectDeliveredOnce(restarted);
});

test("a device slower than the send timeout: copies overlap, shown once [R8, R9]", async () => {
  faults.latencyMs = 150;
  const { api } = await startBoth({ sendTimeoutMs: 30, leaseMs: 60 });
  await book(api);
  await seen("sent");
  await vi.waitFor(() => expect(count("not shown again")).toBeGreaterThanOrEqual(1), { timeout: 3_000 });
  expect(count("DISPLAYED")).toBe(1);
});

test("the device can't save: no display and no ack until it can [R7, R8]", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(async () => vi.restoreAllMocks());
  const blocked = join(dir, "inbox.json.tmp");
  await mkdir(blocked);
  const { api } = await startBoth();
  await book(api);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(deviceLog).toEqual([]);

  await rm(blocked, { recursive: true });
  await expectDeliveredOnce(api);
});

test("a change before the first attempt: only the new contact gets it [R15, R18]", async () => {
  const { api } = await startBoth();
  await api.dispatcher.stop(); // nothing can be sent until both requests are in
  await book(api);
  expect(await changeTo(api, BOB)).toBe(200);
  api.dispatcher.start();

  await expectDeliveredOnce(api);
  expect(count(`DISPLAYED`)).toBe(count(`on sms ${BOB}`));
  expect(count(ANA)).toBe(0);
});

test("the old contact is offline at the change: it gets nothing, even when it comes back [R18]", async () => {
  faults.unreachable.add(ANA);
  const { api } = await startBoth();
  await book(api);
  await seen(`offline, message to email ${ANA} missed`, 2);
  expect(await changeTo(api, BOB)).toBe(200);

  await expectDeliveredOnce(api);
  expect(count(`DISPLAYED`)).toBe(count(`on sms ${BOB}`));
  const toAna = count(ANA);
  faults.unreachable.clear(); // the old mailbox works again
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(count(ANA)).toBe(toAna);
  expect(count(`offline, message to email ${ANA}`)).toBe(toAna); // all it ever got were misses
});

test("a change while a copy is on its way to the old contact: its ack is refused, the new contact shows it once [R18, R19, R20]", async () => {
  faults.latencyMs = 150;
  const { api } = await startBoth();
  await book(api);
  await new Promise((resolve) => setTimeout(resolve, 50)); // the copy to ana is on its way
  expect(await changeTo(api, BOB)).toBe(200);

  // The copy in flight can't be recalled: ana sees it, but her ack no longer counts.
  await seen(`from email ${ANA} refused (401)`);
  await seen(`from sms ${BOB} sent`);
  expect(await saved()).toMatchObject({ delivery: { status: "DELIVERED", target: { to: BOB } } });

  const lines = deviceLog.length;
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(deviceLog.slice(lines).filter((line) => line.includes("DISPLAYED"))).toEqual([]);
  expect([count(`DISPLAYED`), count(`on email ${ANA} (`), count(`on sms ${BOB} (`)]).toEqual([2, 1, 1]);
});

test("A → B → A: shown once on A [R20]", async () => {
  faults.ackLossRate = 1;
  const { api } = await startBoth();
  await book(api);
  await seen("lost"); // ana has seen it, but the server doesn't know
  faults.unreachable.add(BOB);
  expect(await changeTo(api, BOB)).toBe(200);
  await seen(`offline, message to sms ${BOB} missed`);

  faults.ackLossRate = 0;
  expect(await changeTo(api, ANA)).toBe(200);
  await expectDeliveredOnce(api);
  expect(count(`DISPLAYED ${(await saved()).booking.code} on email ${ANA}`)).toBe(1);
  expect(count(`on email ${ANA}, not shown again`)).toBeGreaterThanOrEqual(1);
  expect(await saved()).toMatchObject({ delivery: { contactVersion: 3, target: { to: ANA } } });
});

test("two changes at once: the last one wins, shown once there [R20]", async () => {
  const { api } = await startBoth();
  await api.dispatcher.stop();
  await book(api);
  expect(await Promise.all([changeTo(api, BOB), changeTo(api, CID)])).toEqual([200, 200]);
  const { delivery } = await saved();
  expect(delivery.contactVersion).toBe(3);
  api.dispatcher.start();

  await expectDeliveredOnce(api);
  const [winner, loser] = delivery.target.to === BOB ? [BOB, CID] : [CID, BOB];
  expect(count(`DISPLAYED`)).toBe(count(`${winner} (`));
  expect(count(loser)).toBe(0);
});

