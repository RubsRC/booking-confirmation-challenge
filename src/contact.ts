/** Where a guest receives the confirmation. Both channels are simulated. */
export interface Contact {
  channel: "sms" | "email";
  to: string;
}

const PHONE = /^\+[1-9]\d{7,14}$/; // E.164: "+" and 8 to 15 digits
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/; // a name, one "@", a dot in the domain

/** Reads the channel from the contact's format. Returns undefined if it is neither. */
export function parseContact(text: string): Contact | undefined {
  if (PHONE.test(text)) return { channel: "sms", to: text };
  if (EMAIL.test(text)) return { channel: "email", to: text };
  return undefined;
}

/** Compared exactly, as before: `Ana@example.com` and `ana@example.com` are different. */
export function sameContact(a: Contact, b: Contact): boolean {
  return a.channel === b.channel && a.to === b.to;
}

/**
 * ana@example.com → a**@example.com, +525512345678 → +52****78. A one-character
 * email name is hidden too, or the mask would show all of it.
 */
export function maskContact({ channel, to }: Contact): string {
  if (channel === "sms") return `${to.slice(0, 3)}****${to.slice(-2)}`;
  const at = to.lastIndexOf("@");
  const name = [...to.slice(0, at)];
  return `${name.length > 1 ? name[0] : "*"}**${to.slice(at)}`;
}
