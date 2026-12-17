import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Returns `[]` when the file doesn't exist yet, and creates its folder. */
export async function readJsonList<T>(path: string): Promise<T[]> {
  await mkdir(dirname(path), { recursive: true });
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; // first run
    throw error;
  }
  try {
    return JSON.parse(text) as T[];
  } catch (cause) {
    // Starting empty would silently drop what was saved, such as pending confirmations.
    throw new Error(`${path} is not valid JSON; refusing to start without its data`, { cause });
  }
}

/** Written to a temp file, then renamed: a crash leaves the old file or the new one, never half of one. */
export async function writeJsonList<T>(path: string, items: T[]): Promise<void> {
  const temp = `${path}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(items, null, 2), { flush: true });
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Runs tasks one at a time, in order. A failed task rejects for its caller and the next one still runs. */
export function serialQueue() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = last.then(task);
    last = run.catch(() => {});
    return run;
  };
}
