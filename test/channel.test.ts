import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, test } from "vitest";
import { WebhookChannel } from "../src/channel.js";

const message = {
  channel: "email" as const,
  to: "ana@example.com",
  confirmationCode: "a2b34",
  reservationId: "R123",
  deliveryId: "d1",
  ackToken: "t1",
};
const never = new AbortController().signal;

async function device(handler: RequestListener): Promise<string> {
  const server = createServer(handler).listen(0);
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

test.each([
  ["email", "ana@example.com", "/email/ana%40example.com"],
  ["sms", "+525512345678", "/sms/%2B525512345678"],
] as const)("posts the message as JSON to the %s inbox of the contact [R6, R15]", async (channel, to, path) => {
  let received: unknown;
  const url = await device(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received = { method: req.method, path: req.url, type: req.headers["content-type"], body: JSON.parse(body) };
    res.writeHead(202).end();
  });
  await new WebhookChannel(url).send({ ...message, channel, to }, never);
  expect(received).toEqual({ method: "POST", path, type: "application/json", body: { ...message, channel, to } });
});

test("a non-2xx answer is a failed send [R7]", async () => {
  const url = await device((_req, res) => res.writeHead(503).end("busy"));
  await expect(new WebhookChannel(url).send(message, never)).rejects.toThrow("device answered 503");
});

test("an unreachable device is a failed send [R8]", async () => {
  await expect(new WebhookChannel("http://localhost:1").send(message, never)).rejects.toThrow();
});

test("gives up on a device that never answers [R8]", async () => {
  const url = await device(() => {});
  await expect(
    new WebhookChannel(url).send(message, AbortSignal.timeout(50)),
  ).rejects.toThrow(/timeout/i);
});
