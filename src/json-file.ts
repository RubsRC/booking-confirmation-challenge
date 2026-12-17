import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Returns `[]` when the file doesn't exist yet, and creates its folder. Anything else that
 * isn't a list of valid items is an error: starting empty would silently drop what was
 * saved, such as pending confirmations.
 */
export async function readJsonList<T>(
  path: string,
  isItem: (value: Partial<T> | null) => boolean,
): Promise<T[]> {
  await mkdir(dirname(path), { recursive: true });
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; // first run
    throw error;
  }
  let items: unknown;
  try {
    items = JSON.parse(text);
  } catch (cause) {
    throw new Error(`${path} is not valid JSON; refusing to start without its data`, { cause });
  }
  if (!Array.isArray(items) || !items.every(isItem)) {
    throw new Error(`${path} does not hold the expected data; refusing to start without it`);
  }
  return items as T[];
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
  await flushFolder(dirname(path));
}

/**
 * Makes the rename itself survive a power cut. Best effort: the new file is already in
 * place, so reporting a failure here would wrongly say that nothing was saved.
 */
async function flushFolder(path: string): Promise<void> {
  try {
    const folder = await open(path, "r");
    await folder.sync().finally(() => folder.close());
  } catch {
    // Some systems, such as Windows, can't flush a folder.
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
