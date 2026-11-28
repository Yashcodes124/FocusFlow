import {
  Router,
  type NextFunction,
  type Request,
  type Response,
  type Router as ExpressRouter,
} from "express";
import { z } from "zod";
import { Errors } from "../lib/errors.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import {
  getUserVelocityProfile,
  recomputeUserVelocityProfile,
} from "../services/calibration/velocityService.js";
import {
  autoDeferLowestLeverage,
  getTodayCapacity,
} from "../services/capacity/capacityService.js";

const autoDeferRequestSchema = z.object({
  dryRun: z.boolean().optional().default(false),
  taskIds: z.array(z.string().uuid("Invalid task ID format")).max(50).optional(),
});

function requireUserId(req: Request): string {
  if (!req.user?.userId) {
    throw Errors.unauthorized();
  }
  return req.user.userId;
}

export const calibrationRoutes: ExpressRouter = Router();
calibrationRoutes.use(authMiddleware);

calibrationRoutes.get(
  "/profile",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUserId(req);
      const profile = await getUserVelocityProfile(userId);
      res.status(200).json({
        success: true,
        data: profile,
      });
    } catch (error) {
      next(error);
    }
  },
);

calibrationRoutes.post(
  "/recompute",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUserId(req);
      await recomputeUserVelocityProfile(userId);
      const profile = await getUserVelocityProfile(userId);
      res.status(200).json({
        success: true,
        message: "Velocity calibration profile recomputed",
        data: profile,
      });
    } catch (error) {
      next(error);
    }
  },
);

export const capacityRoutes: ExpressRouter = Router();
capacityRoutes.use(authMiddleware);

capacityRoutes.get(
  "/today",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUserId(req);
      const capacity = await getTodayCapacity(userId);
      res.status(200).json({
        success: true,
        data: capacity,
      });
    } catch (error) {
      next(error);
    }
  },
);

capacityRoutes.post(
  "/auto-defer",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = requireUserId(req);
      const parsed = autoDeferRequestSchema.parse(req.body ?? {});
      const result = await autoDeferLowestLeverage(userId, parsed);
      res.status(200).json({
        success: true,
        message: result.committed
          ? result.deferredCount > 0
            ? `Deferred ${result.deferredCount} task${result.deferredCount === 1 ? "" : "s"} to ${result.targetDate}`
            : "No tasks needed deferral"
          : "Auto-defer preview generated",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  },
);
