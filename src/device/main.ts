import { parseArgs } from "node:util";
import { createDevice } from "./device.js";
import { Inbox } from "./inbox.js";

// Example: npm run device -- --offline 10 --ack-loss 0.3 --unreachable ana@exmaple.com
const { values } = parseArgs({
  options: {
    port: { type: "string", default: "4000" },
    offline: { type: "string", default: "0" }, // seconds, from the start
    drop: { type: "string", default: "0" }, // 0 to 1
    "ack-loss": { type: "string", default: "0" }, // 0 to 1
    latency: { type: "string", default: "0" }, // milliseconds
    unreachable: { type: "string", multiple: true, default: [] }, // a phone or address that never answers
  },
});
const apiUrl = process.env.API_URL ?? "http://localhost:3000";
const inboxFile = process.env.INBOX_FILE ?? "data/device-inbox.json";

const port = number("port", 65_535);
const offlineSeconds = number("offline");
const faults = {
  offlineUntil: Date.now() + offlineSeconds * 1_000,
  unreachable: new Set(values.unreachable),
  dropRate: number("drop", 1),
  ackLossRate: number("ack-loss", 1),
  latencyMs: number("latency"),
};

const log = (line: string) => console.log(`[device] ${new Date().toISOString().slice(11)} ${line}`);

createDevice(await Inbox.open(inboxFile), apiUrl, faults, log).listen(port, (error?: Error) => {
  if (error) throw error; // e.g. port already in use
  const notes = [
    offlineSeconds ? `offline for ${offlineSeconds} s` : "",
    values.unreachable.length ? `unreachable: ${values.unreachable.join(", ")}` : "",
  ].filter(Boolean);
  log(`listening on http://localhost:${port}${notes.length ? `, ${notes.join("; ")}` : ""}`);
});

function number(name: Exclude<keyof typeof values, "unreachable">, max = Infinity): number {
  const value = Number(values[name]);
  if (!(value >= 0 && value <= max)) {
    throw new Error(`--${name} must be a number from 0${max === Infinity ? "" : ` to ${max}`}`);
  }
  return value;
}
