import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { Inbox } from "../src/device/inbox.js";

test("copies arriving at the same moment count as new only once, also after a restart [R9]", async () => {
  const dir = await mkdtemp(join(tmpdir(), "inbox-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "inbox.json");
  const a = { confirmationCode: "aaaaa", reservationId: "R1" };
  const b = { confirmationCode: "bbbbb", reservationId: "R2" };

  const inbox = await Inbox.open(path);
  expect(await Promise.all([inbox.add(a), inbox.add(a), inbox.add(b), inbox.add(a)])).toEqual([
    true, false, true, false,
  ]);

  const restarted = await Inbox.open(path);
  expect(await Promise.all([restarted.add(a), restarted.add(b)])).toEqual([false, false]);
});
