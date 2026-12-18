import { expect, test } from "vitest";
import { maskContact, parseContact, sameContact } from "../src/contact.js";

test.each([
  ["+525512345678", "sms"],
  ["+14155550123", "sms"],
  ["+12345678", "sms"],
  ["+123456789012345", "sms"],
  ["ana@example.com", "email"],
  ["ana.maria+hotel@mail.example.mx", "email"],
])("reads %s as %s [R15]", (text, channel) => {
  expect(parseContact(text)).toEqual({ channel, to: text });
});

test.each([
  ["no channel", "ana"],
  ["no plus", "525512345678"],
  ["too short", "+1234567"],
  ["too long", "+1234567890123456"],
  ["leading zero", "+0525512345678"],
  ["spaces in a phone", "+52 55 1234 5678"],
  ["no name", "@example.com"],
  ["no dot in the domain", "ana@example"],
  ["two @", "ana@x@example.com"],
  ["space in an email", "ana maria@example.com"],
])("refuses %s: %s [R15]", (_case, text) => {
  expect(parseContact(text)).toBeUndefined();
});

test.each([
  ["ana@example.com", "a**@example.com"],
  ["a@example.com", "***@example.com"],
  ["+525512345678", "+52****78"],
  ["+12345678", "+12****78"],
])("masks %s as %s [R5, R15]", (text, masked) => {
  expect(maskContact(parseContact(text)!)).toBe(masked);
});

test("contacts are compared exactly, channel included [R16]", () => {
  const ana = { channel: "email", to: "ana@example.com" } as const;
  expect(sameContact(ana, { ...ana })).toBe(true);
  expect(sameContact(ana, { ...ana, to: "Ana@example.com" })).toBe(false);
  expect(sameContact(ana, { channel: "sms", to: "ana@example.com" })).toBe(false);
});
