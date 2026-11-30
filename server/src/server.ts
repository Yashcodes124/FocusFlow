import app from "./app.js";
import {
  registerEmailReminderWorker,
  startEmailReminderScheduler,
  stopEmailReminderScheduler,
} from "./services/emailReminderService.js";
import { initQueue, stopQueue } from "./workers/queue.js";
import { pool } from "../../src/db/index.js";

const port = Number(process.env.PORT) || 3000;

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`app is listening on http://0.0.0.0:${port}`);

  registerEmailReminderWorker();
  void initQueue()
    .catch((error) => {
      console.error(
        "[FocusFlow Queue] Failed to initialize pg-boss queue:",
        error instanceof Error ? error.message : error,
      );
    })
    .finally(() => {
      startEmailReminderScheduler();
    });
});

let isShuttingDown = false;

async function gracefulShutdown(signal: NodeJS.Signals): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[FocusFlow] Received ${signal}, shutting down gracefully...`);

  stopEmailReminderScheduler();

  try {
    await stopQueue();
  } catch (error) {
    console.error(
      "[FocusFlow Queue] Failed to stop pg-boss queue:",
      error instanceof Error ? error.message : error,
    );
  }

  server.close(() => {
    void pool
      .end()
      .catch(() => {
        // Ignore pool close errors during shutdown
      })
      .finally(() => {
        process.exit(0);
      });
  });

  setTimeout(() => {
    process.exit(0);
  }, 10_000).unref();
}

process.once("SIGTERM", () => {
  void gracefulShutdown("SIGTERM");
});

process.once("SIGINT", () => {
  void gracefulShutdown("SIGINT");
});
