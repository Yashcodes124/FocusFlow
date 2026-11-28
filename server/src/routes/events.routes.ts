import { Router, type Router as ExpressRouter } from "express";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { subscribeUser } from "../events/sseHub.js";

const router: ExpressRouter = Router();

/**
 * Authenticated Server-Sent Events stream.
 * Strictly requires Authorization: Bearer <token> via authMiddleware
 * (JWTs in query strings are never accepted).
 */
router.get("/stream", authMiddleware, (req, res) => {
  const userId = req.user?.userId;
  if (!userId) {
    return res.status(401).json({
      success: false,
      code: "UNAUTHORIZED",
      message: "Authentication required",
    });
  }

  subscribeUser(userId, res, req);
  return undefined;
});

export default router;
