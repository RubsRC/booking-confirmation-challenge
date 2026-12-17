import { setTimeout as sleep } from "node:timers/promises";
import express, { type Express } from "express";
import type { ConfirmationMessage } from "../channel.js";
import type { Inbox } from "./inbox.js";

/** What can go wrong. Can be changed while the device runs. Rates go from 0 (never) to 1 (always). */
export interface Faults {
  offlineUntil: number;
  dropRate: number;
  ackLossRate: number;
  latencyMs: number;
}

/** A simulated guest's phone: shows each confirmation once and acknowledges every copy. */
export function createDevice(
  inbox: Inbox,
  apiUrl: string,
  faults: Faults,
  log: (line: string) => void = console.log,
): Express {
  const app = express();
  app.use(express.json());

  app.post("/confirmations", async (req, res) => {
    const message = req.body as ConfirmationMessage;
    const { confirmationCode, reservationId } = message;

    const offline = Date.now() < faults.offlineUntil;
    if (offline || Math.random() < faults.dropRate) {
      log(offline ? "offline, message missed" : "message dropped");
      req.socket.destroy(); // the server sees a broken connection, not an answer
      return;
    }
    await sleep(faults.latencyMs);

    // Saved first: if saving fails there is no ack, so the server sends it again.
    const isNew = await inbox.add({ confirmationCode, reservationId });
    log(
      isNew
        ? `DISPLAYED ${confirmationCode} (reservation ${reservationId})`
        : `repeat of ${confirmationCode}, not shown again`,
    );
    res.status(202).end();

    if (Math.random() < faults.ackLossRate) log(`ack for ${confirmationCode} lost`);
    else log(`ack for ${confirmationCode} ${await acknowledge(apiUrl, message)}`);
  });

  return app;
}

// A failed ack isn't retried here: the server sends the message again, and that is acked.
async function acknowledge(apiUrl: string, message: ConfirmationMessage): Promise<string> {
  try {
    const res = await fetch(`${apiUrl}/deliveries/${encodeURIComponent(message.deliveryId)}/ack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: message.ackToken }),
      signal: AbortSignal.timeout(5_000),
    });
    await res.body?.cancel();
    return res.ok ? "sent" : `refused (${res.status})`;
  } catch {
    return "failed, server unreachable";
  }
}
