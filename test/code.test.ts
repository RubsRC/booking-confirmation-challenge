import { expect, test } from "vitest";
import { generateCode } from "../src/code.js";

test("codes are 5 characters and use the whole a-z0-9 alphabet [R2]", () => {
  const codes = Array.from({ length: 5_000 }, generateCode);
  for (const code of codes) expect(code).toMatch(/^[a-z0-9]{5}$/);
  expect(new Set(codes.join("")).size).toBe(36);
});
