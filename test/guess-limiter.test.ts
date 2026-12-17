import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GuessLimiter } from "../src/guess-limiter.js";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

test("limits each client on its own, until the window ends", () => {
  const limiter = new GuessLimiter(2, 60_000);
  expect([limiter.take("a"), limiter.take("a"), limiter.take("a")]).toEqual([0, 0, 60_000]);
  expect(limiter.take("b")).toBe(0);

  vi.advanceTimersByTime(59_999);
  expect(limiter.take("a")).toBe(1);
  vi.advanceTimersByTime(1);
  expect(limiter.take("a")).toBe(0);
});

test("a lookup given back after its window ended earns no extra tries", () => {
  const limiter = new GuessLimiter(1, 60_000);
  limiter.take("a");
  vi.advanceTimersByTime(60_000);
  limiter.take("b"); // starts the new window
  limiter.giveBack("a");
  expect([limiter.take("a"), limiter.take("a")]).toEqual([0, 60_000]);
});
