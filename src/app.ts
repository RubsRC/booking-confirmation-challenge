import express, { type Express } from "express";

/** Builds the API without listening, so tests can run it on any port. */
export function createApp(): Express {
  const app = express();
  app.use(express.json());

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  return app;
}
