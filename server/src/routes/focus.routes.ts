import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import {
  abandonServerFocusSessionController,
  completeFocusSessionController,
  completeServerFocusSessionController,
  getActiveFocusSessionController,
  getFocusOverviewController,
  getLatestTaskContextController,
  issueFocusStreamTicketController,
  pauseFocusSessionController,
  pauseServerFocusSessionController,
  resumeFocusSessionController,
  resumeServerFocusSessionController,
  startFocusSessionController,
  startServerFocusSessionController,
  streamFocusTimerController,
} from "../controllers/focus.controller.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { timerStreamService } from "../services/timerStreamService.js";

const router: ExpressRouter = Router();

/**
 * Authenticates native EventSource connections via a short-lived single-use
 * ticket (?ticket=...) so long-lived JWTs are never placed in query URLs,
 * while also supporting standard Authorization: Bearer headers.
 */
const sseStreamAuthMiddleware = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const rawTicket =
    typeof req.query.ticket === "string" ? req.query.ticket.trim() : "";
  if (rawTicket) {
    const userId = timerStreamService.consumeStreamTicket(rawTicket);
    if (!userId) {
      return res.status(401).json({
        success: false,
        code: "UNAUTHORIZED",
        message: "Stream ticket is invalid or expired",
      });
    }
    req.user = { userId, email: "", authProvider: "jwt" };
    return next();
  }
  return authMiddleware(req, res, next);
};

router.get("/stream", sseStreamAuthMiddleware, streamFocusTimerController);

router.use(authMiddleware);

router.post("/stream-ticket", issueFocusStreamTicketController);
router.get("/overview", getFocusOverviewController);

// Phase 1B server-authoritative focus timer & context-snapshot endpoints
router.get("/active", getActiveFocusSessionController);
router.post("/sessions/start", startServerFocusSessionController);
router.post("/sessions/:id/pause", pauseServerFocusSessionController);
router.post("/sessions/:id/resume", resumeServerFocusSessionController);
router.post("/sessions/:id/complete", completeServerFocusSessionController);
router.post("/sessions/:id/abandon", abandonServerFocusSessionController);
router.get("/tasks/:taskId/latest-context", getLatestTaskContextController);

// Legacy backward-compatible focus endpoints
router.post("/sessions", startFocusSessionController);
router.patch("/sessions/:id/pause", pauseFocusSessionController);
router.patch("/sessions/:id/resume", resumeFocusSessionController);
router.patch("/sessions/:id/complete", completeFocusSessionController);

export default router;
