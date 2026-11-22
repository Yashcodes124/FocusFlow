import { Router, type Router as ExpressRouter } from "express";
import {
  getEnergyProfileController,
  postDailyBriefingController,
} from "../controllers/analytics.controller.js";
import { authMiddleware } from "../middlewares/auth.middleware.js";

const router: ExpressRouter = Router();

router.use(authMiddleware);
router.get("/energy-profile", getEnergyProfileController);
router.post("/daily-briefing", postDailyBriefingController);

export default router;
