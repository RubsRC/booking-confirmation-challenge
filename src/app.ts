import express, { type ErrorRequestHandler, type Express } from "express";
import { changeContact, createBooking, NoFreeCodeError } from "./bookings.js";
import { maskContact, parseContact } from "./contact.js";
import { GuessLimiter } from "./guess-limiter.js";
import type { BookingRecord, Delivery, Store } from "./store/store.js";

/** Builds the API without listening, so tests can run it on any port. */
export function createApp(store: Store, limiter = new GuessLimiter()): Express {
  const app = express();
  app.use(express.json());

  app.post("/bookings", async (req, res) => {
    const reservationId = nonEmptyString(req.body?.reservationId);
    const guestText = nonEmptyString(req.body?.guest);
    if (!reservationId || !guestText) {
      res.status(400).json({
        error: "invalid_booking",
        message: "reservationId and guest must be non-empty strings",
      });
      return;
    }
    const guest = parseContact(guestText);
    if (!guest) {
      res.status(400).json(INVALID_CONTACT);
      return;
    }

    const result = await createBooking(store, { reservationId, guest });
    if (result.outcome === "guest_mismatch") {
      res.status(409).json({
        error: "reservation_conflict",
        message: "this reservation already has a booking for a different guest; " +
          "to change the contact, use PUT /bookings/:reservationId/contact",
      });
      return;
    }
    // The code is left out on purpose: the guest gets it only through the channel.
    res.status(result.outcome === "created" ? 201 : 200).json({
      reservationId,
      status: bookingStatus(result.record.delivery.status),
    });
  });

  app.put("/bookings/:reservationId/contact", async (req, res) => {
    const guestText = nonEmptyString(req.body?.guest);
    const guest = guestText && parseContact(guestText);
    if (!guest) {
      res.status(400).json(INVALID_CONTACT);
      return;
    }
    const { reservationId } = req.params;
    const result = await changeContact(store, reservationId, guest);
    if (result.outcome === "not_found") {
      res.status(404).json({ error: "not_found" });
      return;
    }
    if (result.outcome === "delivered") {
      res.status(409).json({
        error: "already_delivered",
        message: "the guest has already acknowledged the confirmation",
      });
      return;
    }
    // Like POST, no code and no contact in the answer.
    const status = result.outcome === "unchanged" ? result.status : "PENDING";
    res.json({ reservationId, status: bookingStatus(status) });
  });

  app.post("/deliveries/:id/ack", async (req, res) => {
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    // Checked and marked in one store step, so it can't race a contact change.
    const result = await store.markDelivered(req.params.id, token, Date.now());
    if (result === "not_found") res.status(404).json({ error: "not_found" });
    else if (result === "wrong_token") res.status(401).json({ error: "wrong_token" });
    else res.status(204).end(); // a repeated ack changes nothing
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
    guest: maskContact(delivery.target), // the current contact
    createdAt: new Date(booking.createdAt).toISOString(),
    delivery: {
      status: delivery.status,
      deliveredAt: delivery.deliveredAt === null ? null : new Date(delivery.deliveredAt).toISOString(),
    },
  };
}

const INVALID_CONTACT = {
  error: "invalid_contact",
  message: "guest must be an email address or a phone number in E.164 format, such as +525512345678",
};

function bookingStatus(status: Delivery["status"]): "DELIVERED" | "PENDING_DELIVERY" {
  return status === "DELIVERED" ? "DELIVERED" : "PENDING_DELIVERY";
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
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
