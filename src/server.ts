import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);

createApp().listen(port, (error?: Error) => {
  if (error) throw error; // e.g. port already in use
  console.log(`API listening on http://localhost:${port}`);
});
