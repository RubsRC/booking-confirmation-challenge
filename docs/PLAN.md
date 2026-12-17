# Booking Confirmation Delivery: Plan

Plan for a 4-hour time-box. Requirements in my own words, with IDs, live in [`REQUIREMENTS.md`](./REQUIREMENTS.md). How AI was used is in [`AI_LOG.md`](../AI_LOG.md); time in [`TIME_LOG.md`](../TIME_LOG.md).

## Goal
`POST /bookings` creates a booking with a unique 5-character code. The confirmation reaches the guest **out of band**, is **retried until the guest's device acknowledges it**, survives the device being offline, and the guest **never sees it twice**. `GET /:code` returns the booking.

## The key decision: delivery semantics
"Retry until acknowledged" and "never receive it twice" can't both hold at the network level: if the device receives the message and the ack is lost, the server must retry, and the device receives it again. Exactly-once *delivery* isn't achievable over an unreliable channel; exactly-once *effect* is.

**So:** the server delivers **at least once**, and the guest's device is an **idempotent receiver**: it remembers the codes it has already received, re-acks a repeat, and never shows it again. On top of that, the server closes every duplicate it can on its own side:

| Source of a duplicate | Guard |
|---|---|
| Client retries `POST /bookings` for the same reservation | POST is idempotent on `reservationId`: same code, no second delivery |
| Two send attempts for the same delivery at once | A lease (`leasedUntil`) allows one attempt in flight per delivery |
| Ack arrives while a retry is being prepared | Status re-read right before each send; ack is idempotent |
| Server restarts mid-retry | Delivery state is persisted; the worker resumes, it doesn't restart from scratch |
| Ack lost after the device received it | Device de-duplicates by code and re-acks |

## Design

```
 client ──POST /bookings──▶ API ──(one write)──▶ Store: booking + delivery (PENDING)
                                                     ▲
 client ──GET /:code─────▶ API ──────read────────────┘
                                                     │
                     Dispatcher (loop) ──due & not leased──▶ Channel (webhook)
                                                              │
                                                   Simulated guest device
                                                   (may be offline / lose acks)
                                                              │
 API ◀──POST /deliveries/:id/ack {token}───────────────────────┘
```

- **Store**: an interface where every method is `async`. Two implementations: in-memory and a JSON file (writes serialized through a queue, written atomically via temp file + rename). No database, per the brief.
- **Code generator**: 5 characters from `a-z0-9` (36^5 ≈ 60.5M), `crypto.randomInt`. Uniqueness is enforced by the store's atomic `createBooking` (the code check and the save are one serialized write), with a bounded retry on collision.
- **Outbox**: the booking and its delivery record are written together, so neither can exist without the other.
- **Dispatcher**: polls for due `PENDING` deliveries, takes a lease (first attempts before retries, so devices that hang don't delay new guests), sends, and schedules the next attempt with exponential backoff (base 1 s, cap 60 s, configurable) and jitter between half and all of it, so there is always time for an ack before a resend. It never gives up; after N attempts it flags the delivery as `stuck` for alerting and keeps trying.
- **Channel**: an interface; the implementation is a webhook to the simulated device. A 2xx means "transport accepted", not "delivered". Only the ack marks a delivery `DELIVERED`.
- **Ack**: `POST /deliveries/:id/ack` with a per-delivery random token, so an ack can't be forged by guessing an id.
- **Simulated device**: a separate small server with switches for being offline for N seconds, dropping messages, losing acks, and latency. It saves received confirmations to a small inbox file, so it still recognizes repeats after a restart, and logs `DISPLAYED` once per code.

### API
| Method & path | Behavior |
|---|---|
| `POST /bookings` `{ reservationId, guest }` | 201 with `{ reservationId, status: "PENDING_DELIVERY" }` (no code in the response). Same reservation and guest again → 200, same booking. Same reservation, different guest → 409. |
| `GET /:code` | Code must match `^[a-z0-9]{5}$` (case-insensitive). 200 with booking details (guest contact masked) and delivery status; 404 if unknown; 429 after 20 unknown codes in a minute from one address (extra). |
| `POST /deliveries/:id/ack` `{ token }` | 204; idempotent; 401 on a wrong token. |
| `GET /health` | Liveness plus delivery counts, attempts and time to delivery (extra). |

### Data
- **Booking**: `code`, `reservationId`, `guest`, `createdAt`
- **Delivery**: `id`, `code`, `reservationId`, `target`, `status` (`PENDING` / `DELIVERED`), `attempts`, `nextAttemptAt`, `leasedUntil`, `ackToken`, `stuck`, `lastError`, `createdAt`, `deliveredAt`

## Milestones (time budget)
| # | Block | Budget | Done when |
|---|---|---|---|
| 1 | Scaffold, `REQUIREMENTS.md` from the brief, README skeleton, logs | 15 min | `npm test` runs |
| 2 | Store (memory + file), code generator, `POST` + `GET` | 45 min | Create and look up a booking with curl; collision test passes |
| 3 | Delivery record, dispatcher, backoff, lease, ack, simulated device | 75 min | Device offline 10 s → back online → shown once, marked `DELIVERED` |
| 4 | Tests | 45 min | All green (see test plan) |
| 5 | Extras (in priority order, as time allows) | 30 min | Each one documented |
| 6 | README, run from a fresh clone | 30 min | `npm i && npm run demo` works |

**Cut rule:** if block 3 isn't done at 2:30 elapsed, extras are dropped and the time goes to tests and the README. Work stops at 4:00; anything unfinished goes to NOT BUILT.

## Test plan
- Code generator: format, alphabet, and a forced collision that must retry.
- Store: 100 concurrent `POST`s → 100 distinct codes; file store reloads its state.
- Idempotent POST: same reservation twice → one booking, one delivery.
- Dispatcher (fake clock): retries follow the backoff schedule; no two attempts in flight; stops after ack.
- End to end: device offline, then online → displayed exactly once; ack lost → redelivered, re-acked, **not** displayed again.
- `GET /:code`: found, not found, invalid format.

## Scope
- **Must:** everything in `REQUIREMENTS.md`.
- **Should:** file store with restart recovery; delivery status in `GET /:code`.
- **Could:** `/health` and simple metrics (pending count, attempts, time to delivery); structured JSON logs; a scripted demo of the failure scenarios; rate limiting on `GET /:code` (moved here from Won't, as we were ahead of time).
- **Won't (this time-box):** real email/SMS/push, auth on `POST`, multi-instance coordination beyond the lease, code expiry, UI.

## Open questions (sent to Pentice, Dec 17) and working assumptions
1. "Never receive the same confirmation twice": **assumed** to mean the guest's device shows it once (it de-duplicates), since a lost ack forces a retry.
2. Retried `POST` for the same reservation: **assumed** idempotent, returning the existing booking.

If an answer arrives during the window, the affected assumption is updated in the README.

## Working agreement
- AI (Claude Code) does most of the typing; I own every line. Rules for the session are in [`CLAUDE.md`](../CLAUDE.md).
- One commit per finished task, with a test or a run behind it. History is never rewritten, so the git log matches `TIME_LOG.md`.
