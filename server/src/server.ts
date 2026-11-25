import app from "./app.js";
import { startEmailReminderScheduler } from "./services/emailReminderService.js";

const port = Number(process.env.PORT) || 3000;

app.listen(port, "0.0.0.0", () => {
  console.log(`app is listening on http://0.0.0.0:${port}`);
  startEmailReminderScheduler();
});
