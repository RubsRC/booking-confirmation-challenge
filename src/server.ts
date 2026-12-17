import { createApp } from "./app.js";
import { FileStore } from "./store/file-store.js";

const port = Number(process.env.PORT ?? 3000);
const dataFile = process.env.DATA_FILE ?? "data/bookings.json";

const store = await FileStore.open(dataFile);

createApp(store).listen(port, (error?: Error) => {
  if (error) throw error; // e.g. port already in use
  console.log(`API listening on http://localhost:${port}, saving to ${dataFile}`);
});
