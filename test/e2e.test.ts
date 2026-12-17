import { mkdir, mkdtemp, rm } from "node:fs/promises";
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

// The real server and the real device, over HTTP and with files, on faster timings.
const FAST = { pollMs: 10, baseDelayMs: 40, maxDelayMs: 80, sendTimeoutMs: 500, leaseMs: 1_000 };

let dir: string;
let faults: Faults;
let deviceLog: string[];
let cleanups: (() => Promise<unknown>)[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "e2e-"));
  faults = { offlineUntil: 0, dropRate: 0, ackLossRate: 0, latencyMs: 0 };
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
  const channel = new WebhookChannel(`http://localhost:${devicePort}/confirmations`);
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

async function book(api: { port: number }) {
  const res = await fetch(`http://localhost:${api.port}/bookings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reservationId: "R123", guest: "ana@example.com" }),
  });
  expect(res.status).toBe(201);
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
