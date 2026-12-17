import { timingSafeEqual } from "node:crypto";
import express, { type ErrorRequestHandler, type Express } from "express";
import { createBooking, NoFreeCodeError } from "./bookings.js";
import { GuessLimiter } from "./guess-limiter.js";
import type { BookingRecord, Store } from "./store/store.js";

/** Builds the API without listening, so tests can run it on any port. */
export function createApp(store: Store, limiter = new GuessLimiter()): Express {
  const app = express();
  app.use(express.json());

  app.post("/bookings", async (req, res) => {
    const reservationId = nonEmptyString(req.body?.reservationId);
    const guest = nonEmptyString(req.body?.guest);
    if (!reservationId || !guest) {
      res.status(400).json({
        error: "invalid_booking",
        message: "reservationId and guest must be non-empty strings",
      });
      return;
    }

    const result = await createBooking(store, { reservationId, guest });
    if (result.outcome === "guest_mismatch") {
      res.status(409).json({
        error: "reservation_conflict",
        message: "this reservation already has a booking for a different guest",
      });
      return;
    }
    // The code is left out on purpose: the guest gets it only through the channel.
    res.status(result.outcome === "created" ? 201 : 200).json({
      reservationId,
      status: result.record.delivery.status === "DELIVERED" ? "DELIVERED" : "PENDING_DELIVERY",
    });
  });

  app.post("/deliveries/:id/ack", async (req, res) => {
    const delivery = await store.findDelivery(req.params.id);
    if (!delivery) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (!sameToken(req.body?.token, delivery.ackToken)) {
      res.status(401).json({ error: "wrong_token" });
      return;
    }
    await store.markDelivered(delivery.id, Date.now()); // a repeated ack changes nothing
    res.status(204).end();
  });

  app.get("/health", async (_req, res) => {
    res.json({ status: "ok", deliveries: await store.stats() });
  });

  // One-segment routes such as /health must go above this one.
  app.get("/:code", async (req, res) => {
    const code = req.params.code.toLowerCase();
    if (!/^[a-z0-9]{5}$/.test(code)) {
      res.status(404).json({ error: "not_found" }); // not a possible code, so not a guess
      return;
    }
    const client = req.ip ?? "unknown";
    const waitMs = limiter.take(client);
    if (waitMs > 0) {
      res.set("Retry-After", String(Math.ceil(waitMs / 1_000)));
      res.status(429).json({ error: "too_many_unknown_codes" });
      return;
    }
    const record = await store.findByCode(code);
    if (!record) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    limiter.giveBack(client);
    res.json(bookingDetails(record));
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });
  app.use(handleError);

  return app;
}

/** Codes are short enough to guess, so this returns no ack token, delivery id or full contact. */
function bookingDetails({ booking, delivery }: BookingRecord) {
  return {
    confirmationCode: booking.code,
    reservationId: booking.reservationId,
    guest: maskContact(booking.guest),
    createdAt: new Date(booking.createdAt).toISOString(),
    delivery: {
      status: delivery.status,
      deliveredAt: delivery.deliveredAt === null ? null : new Date(delivery.deliveredAt).toISOString(),
    },
  };
}

/**
 * ana@example.com → a**@example.com; anything that isn't an email keeps only its first
 * character. A one-character name is hidden too, or the mask would show all of it.
 */
function maskContact(contact: string): string {
  const at = contact.lastIndexOf("@");
  const name = [...(at > 0 ? contact.slice(0, at) : contact)];
  return `${name.length > 1 ? name[0] : "*"}**${at > 0 ? contact.slice(at) : ""}`;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function sameToken(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
}

const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof NoFreeCodeError) {
    res.status(503).json({ error: "no_free_code", message: "try again later" });
    return;
  }
  // Express and its body parser set a 4xx status when the request itself is at fault.
  if (error?.status >= 400 && error?.status < 500) {
    const malformed = error.type === "entity.parse.failed";
    res.status(error.status).json({ error: malformed ? "invalid_json" : "bad_request" });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "internal_error" });
};
