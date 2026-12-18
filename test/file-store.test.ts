import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createBooking } from "../src/bookings.js";
import { FileStore } from "../src/store/file-store.js";
import { email } from "./stores.js";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bookings-"));
  file = join(dir, "bookings.json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const ana = { reservationId: "R1", guest: email("ana@example.com") };
const bob = { reservationId: "R2", guest: email("bob@example.com") };

test("bookings and deliveries survive a restart [R4, R8]", async () => {
  const before = await FileStore.open(file);
  await createBooking(before, ana, () => "aaaaa");

  const after = await FileStore.open(file);
  expect(await after.findByCode("aaaaa")).toEqual(await before.findByCode("aaaaa"));
  expect((await createBooking(after, ana)).outcome).toBe("existing");
});

test("a contact change survives a restart [R17, R18]", async () => {
  const before = await FileStore.open(file);
  await createBooking(before, ana, () => "aaaaa");
  await before.changeContact("R1", { channel: "sms", to: "+525512345678" }, "new-token", 0);

  const after = await FileStore.open(file);
  expect((await after.findByCode("aaaaa"))?.delivery).toMatchObject({
    target: { channel: "sms", to: "+525512345678" },
    contactVersion: 2,
    ackToken: "new-token",
  });
});

test("a delivery being sent when the server dies is retried after its lease expires [R8]", async () => {
  const before = await FileStore.open(file);
  await createBooking(before, ana);
  const now = Date.now() + 1;
  const [claimed] = await before.claimDue(() => now, 5_000, 10);

  const after = await FileStore.open(file);
  expect(await after.claimDue(() => now, 5_000, 10)).toEqual([]);
  expect(await after.claimDue(() => now + 5_000, 5_000, 10)).toMatchObject([{ id: claimed!.id, attempts: 2 }]);
});

test("a lease counts from when the claim runs, not from when it joined the queue [R9]", async () => {
  const store = await FileStore.open(file);
  await createBooking(store, ana);

  let now = Date.now() + 1;
  const claim = store.claimDue(() => now, 5_000, 10);
  now += 20_000; // longer than the lease, as if other writes were ahead in the queue
  expect(await claim).toMatchObject([{ leasedUntil: now + 5_000 }]);
  expect(await store.claimDue(() => now, 5_000, 10)).toEqual([]);
});

test("concurrent bookings all reach the file [R3, R4]", async () => {
  const store = await FileStore.open(file);
  await Promise.all(
    Array.from({ length: 50 }, (_, i) => createBooking(store, { reservationId: `R${i}`, guest: email("ana@example.com") })),
  );
  expect(JSON.parse(await readFile(file, "utf8"))).toHaveLength(50);
});

// Real file system errors: a directory sits where the store needs to write.
test.each([
  ["writing the temp file", () => `${file}.tmp`],
  ["replacing the data file", () => file],
])("a save that fails while %s leaves no booking or delivery behind [R4]", async (_step, blockedPath) => {
  const store = await FileStore.open(file);
  await mkdir(blockedPath());

  await expect(createBooking(store, bob, () => "bbbbb")).rejects.toThrow(/EISDIR|ENOTEMPTY|EEXIST/);
  expect(await store.findByCode("bbbbb")).toBeUndefined();

  // Nothing on disk either, and the store still works once the problem is gone.
  await rm(blockedPath(), { recursive: true });
  expect(await readdir(dir)).toEqual([]);
  expect((await createBooking(store, bob, () => "bbbbb")).outcome).toBe("created");
  expect(await (await FileStore.open(file)).findByCode("bbbbb")).toBeDefined();
});

test("a failed save keeps earlier bookings [R4]", async () => {
  const store = await FileStore.open(file);
  await createBooking(store, ana, () => "aaaaa");
  await mkdir(`${file}.tmp`);
  await expect(createBooking(store, bob, () => "bbbbb")).rejects.toThrow();

  const reopened = await FileStore.open(file);
  expect(await reopened.findByCode("aaaaa")).toBeDefined();
  expect(await reopened.findByCode("bbbbb")).toBeUndefined();
});

test("a half-written temp file from a crash is ignored [R4]", async () => {
  await createBooking(await FileStore.open(file), ana, () => "aaaaa");
  await writeFile(`${file}.tmp`, '[{"booking":');

  const store = await FileStore.open(file);
  expect(await store.findByCode("aaaaa")).toBeDefined();
  expect((await createBooking(store, bob)).outcome).toBe("created");
});

test.each([
  ["broken JSON", "{oops", /not valid JSON/],
  ["an empty file", "", /not valid JSON/],
  ["an object", "{}", /expected data/],
  ["null", "null", /expected data/],
  ["a list of something else", "[1, null]", /expected data/],
  ["a booking without its delivery", '[{"booking":{"code":"aaaaa"}}]', /expected data/],
  [
    "a file from before contacts had a channel [R15]",
    '[{"booking":{"code":"aaaaa","guest":"ana"},"delivery":{"id":"d1","target":"ana"}}]',
    /expected data/,
  ],
])("a damaged data file stops the start instead of losing bookings: %s [R8]", async (_case, text, error) => {
  await writeFile(file, text);
  await expect(FileStore.open(file)).rejects.toThrow(error);
  expect(await readFile(file, "utf8")).toBe(text); // left as it was, for someone to repair
});
