# Booking Confirmation Delivery

Creates bookings with a unique 5-character code and delivers the confirmation to the guest out of band, retrying until their device acknowledges it.

Requirements: [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) · Design: [`docs/PLAN.md`](docs/PLAN.md)

## HOW TO RUN
Needs Node 22 or later.

```sh
npm install
npm run demo   # about 25 s: offline device, lost acks, device restart, server killed mid-delivery
npm test
```

To try it by hand, run the server and the simulated guest device in two terminals:

```sh
npm run dev                                       # API on http://localhost:3000
npm run device -- --offline 10 --ack-loss 0.3     # also --drop 0.3 and --latency 200 (ms)
```

```sh
curl -X POST http://localhost:3000/bookings -H 'content-type: application/json' \
  -d '{"reservationId": "R123", "guest": "ana@example.com"}'
curl http://localhost:3000/a2b34                  # use the code the device displayed
curl http://localhost:3000/health                 # pending, stuck and delivered counts, time to delivery
```

## ASSUMPTIONS
_To be written. Working assumptions are in [`docs/PLAN.md`](docs/PLAN.md) for now._

## NOT BUILT
_To be written._

## AI LOG
See [`AI_LOG.md`](AI_LOG.md). _Summary to be written._

## TIME SPENT
See [`TIME_LOG.md`](TIME_LOG.md). _Total to be written._
