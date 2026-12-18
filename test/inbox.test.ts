import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { Inbox } from "../src/device/inbox.js";

test("copies arriving at the same moment count as new only once, also after a restart [R9]", async () => {
  const dir = await mkdtemp(join(tmpdir(), "inbox-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "inbox.json");
  const a = { channel: "email" as const, to: "ana@example.com", confirmationCode: "aaaaa", reservationId: "R1" };
  const b = { ...a, confirmationCode: "bbbbb", reservationId: "R2" };

  const inbox = await Inbox.open(path);
  expect(await Promise.all([inbox.add(a), inbox.add(a), inbox.add(b), inbox.add(a)])).toEqual([
    true, false, true, false,
  ]);

  const restarted = await Inbox.open(path);
  expect(await Promise.all([restarted.add(a), restarted.add(b)])).toEqual([false, false]);
});

test("each contact is its own inbox: the same code is new once per contact [R20]", async () => {
  const dir = await mkdtemp(join(tmpdir(), "inbox-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const inbox = await Inbox.open(join(dir, "inbox.json"));
  const email = { channel: "email" as const, to: "ana@example.com", confirmationCode: "aaaaa", reservationId: "R1" };
  const sms = { ...email, channel: "sms" as const, to: "+525512345678" };

  expect(await inbox.add(email)).toBe(true);
  expect(await inbox.add(sms)).toBe(true);
  expect(await inbox.add({ ...email, to: "Ana@example.com" })).toBe(true); // a different address
  expect(await inbox.add(email)).toBe(false);
  expect(await inbox.add(sms)).toBe(false);
});

test("an inbox file from before contacts had a channel is refused [R20]", async () => {
  const dir = await mkdtemp(join(tmpdir(), "inbox-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "inbox.json");
  await writeFile(path, '[{"confirmationCode":"aaaaa","reservationId":"R1"}]');
  await expect(Inbox.open(path)).rejects.toThrow(/expected data/);
});
