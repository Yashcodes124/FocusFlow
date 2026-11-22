import type { NextFunction, Request, Response } from "express";
import { Errors } from "../lib/errors.js";
import {
  generateDailyBriefingService,
  getEnergyProfileService,
} from "../services/analytics.service.js";

export const getEnergyProfileController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const tz =
      typeof req.query.timezone === "string" ? req.query.timezone : undefined;
    const data = await getEnergyProfileService(userId, tz);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    return next(error);
  }
};

export const postDailyBriefingController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const bodyTz =
      req.body && typeof req.body === "object" && typeof req.body.timezone === "string"
        ? req.body.timezone
        : undefined;
    const queryTz =
      typeof req.query.timezone === "string" ? req.query.timezone : undefined;

    const data = await generateDailyBriefingService(userId, bodyTz ?? queryTz);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    return next(error);
  }
};
