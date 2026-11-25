import { Router, type Router as ExpressRouter } from "express";
import { getCalendarFeedController } from "../controllers/calendar.controller.js";

const router: ExpressRouter = Router();

// Token-authenticated subscribable iCal feed (supports /feed/:token.ics and /feed/:token)
router.get("/feed/:token", getCalendarFeedController);

export default router;
