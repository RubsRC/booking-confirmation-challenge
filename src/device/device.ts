import { setTimeout as sleep } from "node:timers/promises";
import express, { type Express, type Request, type Response } from "express";
import type { ConfirmationMessage } from "../channel.js";
import type { Inbox } from "./inbox.js";

/** What can go wrong. Can be changed while the device runs. Rates go from 0 (never) to 1 (always). */
export interface Faults {
  offlineUntil: number;
  /** Phones or addresses that never answer, such as a mistyped email. */
  unreachable: Set<string>;
  dropRate: number;
  ackLossRate: number;
  latencyMs: number;
}

/**
 * The simulated guests' phones and mailboxes, at `/sms/<phone>` and `/email/<address>`.
 * Each contact shows a confirmation once and acknowledges every copy.
 */
export function createDevice(
  inbox: Inbox,
  apiUrl: string,
  faults: Faults,
  log: (line: string) => void = console.log,
): Express {
  const app = express();
  app.use(express.json());

  async function receive(channel: "sms" | "email", req: Request, res: Response): Promise<void> {
    const to = String(req.params.to); // the inbox it arrived at, not what the body says
    const message = req.body as ConfirmationMessage;
    const { confirmationCode, reservationId } = message;
    const contact = `${channel} ${to}`;

    const offline = Date.now() < faults.offlineUntil || faults.unreachable.has(to);
    if (offline || Math.random() < faults.dropRate) {
      log(offline ? `offline, message to ${contact} missed` : `message to ${contact} dropped`);
      req.socket.destroy(); // the server sees a broken connection, not an answer
      return;
    }
    await sleep(faults.latencyMs);

    // Saved first: if saving fails there is no ack, so the server sends it again.
    const isNew = await inbox.add({ channel, to, confirmationCode, reservationId });
    log(
      isNew
        ? `DISPLAYED ${confirmationCode} on ${contact} (reservation ${reservationId})`
        : `repeat of ${confirmationCode} on ${contact}, not shown again`,
    );
    res.status(202).end();

    if (Math.random() < faults.ackLossRate) log(`ack for ${confirmationCode} from ${contact} lost`);
    else log(`ack for ${confirmationCode} from ${contact} ${await acknowledge(apiUrl, message)}`);
  }

  app.post("/sms/:to", (req, res) => receive("sms", req, res));
  app.post("/email/:to", (req, res) => receive("email", req, res));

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
