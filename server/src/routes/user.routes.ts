import { Router, type Router as ExpressRouter } from "express";
import {
  createUserController,
  getMeController,
  getNotificationPreferencesController,
  getUserByIdController,
  loginUserController,
  logoutUserController,
  rotateCalendarFeedTokenController,
  updateMeController,
  updateNotificationPreferencesController,
} from "../controllers/user.controller.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { authRateLimiter } from "../middlewares/rateLimit.middleware.js";

const router: ExpressRouter = Router();

router.post("/register", authRateLimiter, createUserController);
router.post("/login", authRateLimiter, loginUserController);
router.post("/logout", authMiddleware, logoutUserController);
router.get("/me", authMiddleware, getMeController);
router.patch("/me", authMiddleware, updateMeController);
router.put("/me", authMiddleware, updateMeController);
router.get(
  "/me/notifications",
  authMiddleware,
  getNotificationPreferencesController,
);
router.patch(
  "/me/notifications",
  authMiddleware,
  updateNotificationPreferencesController,
);
router.post(
  "/me/notifications/rotate-token",
  authMiddleware,
  rotateCalendarFeedTokenController,
);
router.get("/:id", authMiddleware, getUserByIdController);

export default router;
