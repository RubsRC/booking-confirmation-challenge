import { createApp } from "./app.js";
import { WebhookChannel } from "./channel.js";
import { Dispatcher } from "./dispatcher.js";
import { FileStore } from "./store/file-store.js";

const port = positiveNumber("PORT", 3000);
const dataFile = process.env.DATA_FILE ?? "data/bookings.json";
const deviceUrl = process.env.DEVICE_URL ?? "http://localhost:4000"; // + /sms/<phone> or /email/<address>

const store = await FileStore.open(dataFile);
const dispatcher = new Dispatcher(store, new WebhookChannel(deviceUrl), {
  baseDelayMs: positiveNumber("RETRY_BASE_MS", 1_000),
  maxDelayMs: positiveNumber("RETRY_MAX_MS", 60_000),
});

const server = createApp(store).listen(port, (error?: Error) => {
  if (error) throw error; // e.g. port already in use
  console.log(`API listening on http://localhost:${port}, saving to ${dataFile}`);
  console.log(`Delivering confirmations to ${deviceUrl}`);
  dispatcher.start(); // only once the API can receive acks
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await dispatcher.stop();
    server.close();
    server.closeIdleConnections();
  });
}

function positiveNumber(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!(value > 0)) throw new Error(`${name} must be a positive number`);
  return value;
}
