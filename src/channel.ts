export interface ConfirmationMessage {
  to: string;
  confirmationCode: string;
  reservationId: string;
  /** What the device needs to acknowledge: POST /deliveries/:deliveryId/ack with the token. */
  deliveryId: string;
  ackToken: string;
}

export interface Channel {
  /**
   * Resolves when the transport accepted the message, which does not mean the guest got it.
   * Rejects if it didn't, and must give up when the signal aborts.
   */
  send(message: ConfirmationMessage, signal: AbortSignal): Promise<void>;
}

/** Posts the confirmation to the simulated guest device. */
export class WebhookChannel implements Channel {
  constructor(private readonly url: string) {}

  async send(message: ConfirmationMessage, signal: AbortSignal): Promise<void> {
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(message),
      signal,
    });
    await res.body?.cancel(); // only the status matters; this frees the connection
    if (!res.ok) throw new Error(`device answered ${res.status}`);
  }
}
