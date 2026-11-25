import type { NextFunction, Request, Response } from "express";
import { getCalendarFeedByTokenService } from "../services/calendar.service.js";

export const getCalendarFeedController = async (
  req: Request<{ token: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const icsContent = await getCalendarFeedByTokenService(req.params.token);
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      'inline; filename="focusflow-calendar.ics"',
    );
    res.setHeader("Cache-Control", "private, max-age=300");
    return res.status(200).send(icsContent);
  } catch (error) {
    return next(error);
  }
};
