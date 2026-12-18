import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { FileStore } from "../src/store/file-store.js";
import { MemoryStore } from "../src/store/memory-store.js";
import type { Contact } from "../src/contact.js";
import type { Store } from "../src/store/store.js";

async function openFileStore(): Promise<Store> {
  const dir = await mkdtemp(join(tmpdir(), "bookings-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return FileStore.open(join(dir, "bookings.json"));
}

/** For `describe.each`: both stores must pass the same tests. */
export const stores: [name: string, open: () => Promise<Store>][] = [
  ["MemoryStore", async () => new MemoryStore()],
  ["FileStore", openFileStore],
];

export const email = (to: string): Contact => ({ channel: "email", to });
export const sms = (to: string): Contact => ({ channel: "sms", to });
