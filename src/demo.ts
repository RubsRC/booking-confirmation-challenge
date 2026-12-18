import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

// Runs the real server and the real device as separate processes, on free ports
// and in a temporary folder, so it never touches data/ or a server already running.

const dir = await mkdtemp(join(tmpdir(), "booking-demo-"));
const [apiPort, devicePort] = [await freePort(), await freePort()];
const apiUrl = `http://localhost:${apiPort}`;
const env = {
  ...process.env,
  PORT: String(apiPort),
  DATA_FILE: join(dir, "bookings.json"),
  DEVICE_URL: `http://localhost:${devicePort}`,
  API_URL: apiUrl,
  INBOX_FILE: join(dir, "inbox.json"),
  RETRY_MAX_MS: "2000", // shorter waits than the default 60 s
};

const output: string[] = [];
const running = new Set<ChildProcess>();

process.once("SIGINT", async () => {
  await cleanUp();
  process.exit(130);
});

try {
  let server = await startServer();

  title("1. The device is online");
  let device = await startDevice();
  await book("R1");
  await expectShownOnce("R1");
  await stop(device);

  title("2. The device is offline for 4 seconds");
  device = await startDevice("--offline", "4");
  await book("R2");
  await expectShownOnce("R2");
  await stop(device);

  title("3. Every ack is lost, then the device restarts");
  device = await startDevice("--ack-loss", "1");
  await book("R3");
  await waitForLine("not shown again");
  await stop(device);
  note("The device restarts with a good connection. It must remember R3.");
  device = await startDevice();
  await expectShownOnce("R3");
  await stop(device);

  title("4. The server is killed while the device is offline");
  device = await startDevice("--offline", "5");
  await book("R4");
  await waitForLine("offline, message to ", " missed");
  await stop(server, "SIGKILL");
  note("Server killed. Starting it again: it must resume R4 by itself.");
  server = await startServer();
  await expectShownOnce("R4");
  await stop(device);

  title("5. The guest mistyped the email, then switches to SMS");
  const typo = "ana@exmaple.com";
  const phone = "+525512345678";
  device = await startDevice("--unreachable", typo);
  await book("R5", typo);
  await waitForLine(`message to email ${typo} missed`);
  await changeContact("R5", phone);
  await expectShownOnce("R5");
  if (!output.some((line) => line.includes(`on sms ${phone} (reservation R5)`))) {
    throw new Error("R5 was not shown on the new phone");
  }
  await stop(device);
  note("The mistyped mailbox starts working. It must get nothing.");
  const restartedAt = output.length;
  device = await startDevice();
  await sleep(2_500); // longer than the longest retry wait
  const reached = output.slice(restartedAt).filter((line) => line.includes(typo));
  if (reached.length > 0) throw new Error(`the old contact got: ${reached.join(" | ")}`);
  note(`OK: nothing reached ${typo}`);

  note("\nAll 5 confirmations were delivered, and each was shown exactly once.");
} catch (error) {
  console.error(`\nDEMO FAILED: ${(error as Error).message}`);
  process.exitCode = 1;
} finally {
  await cleanUp();
}

function title(text: string): void {
  output.length = 0; // waits in a scenario only look at its own lines
  console.log(`\n=== ${text}`);
}

function note(text: string): void {
  console.log(text);
}

async function book(reservationId: string, guest = "ana@example.com"): Promise<void> {
  const res = await fetch(`${apiUrl}/bookings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reservationId, guest }),
  });
  note(`POST /bookings ${reservationId} ${guest} -> ${res.status} ${await res.text()}`);
}

async function changeContact(reservationId: string, guest: string): Promise<void> {
  const res = await fetch(`${apiUrl}/bookings/${reservationId}/contact`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ guest }),
  });
  note(`PUT /bookings/${reservationId}/contact ${guest} -> ${res.status} ${await res.text()}`);
  if (!res.ok) throw new Error(`the contact change was refused (${res.status})`);
}

/** The demo learns the code the way a guest does: from the device. */
async function expectShownOnce(reservationId: string): Promise<void> {
  const shown = await waitForLine(`(reservation ${reservationId})`);
  const code = /DISPLAYED (\w{5})/.exec(shown)![1]!;
  await waitForLine(`ack for ${code} from `, " sent");

  const details = (await (await fetch(`${apiUrl}/${code}`)).json()) as { delivery: { status: string } };
  note(`GET /${code} -> ${JSON.stringify(details)}`);
  if (details.delivery.status !== "DELIVERED") throw new Error(`${reservationId} is not DELIVERED`);

  await sleep(2_500); // longer than the longest retry wait, so an extra send would show up
  const times = output.filter((line) => line.includes(`DISPLAYED ${code}`)).length;
  if (times !== 1) throw new Error(`${reservationId} was shown ${times} times`);
  note(`OK: ${reservationId} delivered and shown once`);
}

/** Waits for a line that contains every one of the parts. */
async function waitForLine(...parts: string[]): Promise<string> {
  const timeoutMs = 20_000;
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(50)) {
    const line = output.find((l) => parts.every((part) => l.includes(part)));
    if (line) return line;
  }
  throw new Error(`a line with ${parts.map((p) => `"${p}"`).join(" and ")} did not appear in ${timeoutMs / 1_000} s`);
}

function startServer(): Promise<ChildProcess> {
  return start("server", ["src/server.ts"], "API listening");
}

function startDevice(...args: string[]): Promise<ChildProcess> {
  return start("device", ["src/device/main.ts", "--port", String(devicePort), ...args], "listening");
}

async function start(name: string, args: string[], ready: string): Promise<ChildProcess> {
  // Node runs tsx as a loader, not through its CLI, so a kill reaches the process itself.
  const child = spawn(process.execPath, ["--import", "tsx", ...args], { env });
  running.add(child);
  const from = output.length;
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", (line) => {
      const text = line.startsWith("[") ? line : `[${name}] ${line}`;
      output.push(text);
      console.log(`  ${text}`);
    });
  }
  while (!output.slice(from).some((line) => line.includes(ready))) {
    if (child.exitCode !== null) throw new Error(`${name} stopped while starting`);
    await sleep(20);
  }
  return child;
}

async function stop(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  running.delete(child);
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill(signal);
  await once(child, "exit");
}

async function cleanUp(): Promise<void> {
  await Promise.all([...running].map((child) => stop(child)));
  await rm(dir, { recursive: true, force: true });
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0);
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}
