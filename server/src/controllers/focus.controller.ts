import type { NextFunction, Request, Response } from "express";
import { Errors } from "../lib/errors.js";
import {
  completeFocusSessionService,
  getFocusOverviewService,
  pauseFocusSessionService,
  resumeFocusSessionService,
  startFocusSessionService,
} from "../services/focus.service.js";
import { timerStreamService } from "../services/timerStreamService.js";
import {
  completeFocusSessionSchema,
  pauseFocusSessionSchema,
  resumeFocusSessionSchema,
  startFocusSessionSchema,
} from "../validators/focus.validator.js";

export const issueFocusStreamTicketController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const ticket = timerStreamService.issueStreamTicket(userId);
    return res.status(200).json({
      success: true,
      data: { ticket },
    });
  } catch (error) {
    return next(error);
  }
};

export const streamFocusTimerController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    timerStreamService.registerClient(userId, res, req);
    res.write(": connected\n\n");

    const latest = timerStreamService.getLatestSnapshot(userId);
    if (latest) {
      timerStreamService.sendEvent(res, "timer", latest);
    }
  } catch (error) {
    return next(error);
  }
};

export const getFocusOverviewController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const tz =
      typeof req.query.timezone === "string" && req.query.timezone.trim()
        ? req.query.timezone.trim()
        : "UTC";
    const data = await getFocusOverviewService(userId, tz);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    return next(error);
  }
};

export const startFocusSessionController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = startFocusSessionSchema.parse(req.body ?? {});
    const session = await startFocusSessionService(userId, payload);

    return res.status(201).json({
      success: true,
      message: "Focus session started",
      data: session,
    });
  } catch (error) {
    return next(error);
  }
};

export const pauseFocusSessionController = async (
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = pauseFocusSessionSchema.parse(req.body ?? {});
    const session = await pauseFocusSessionService(
      req.params.id,
      userId,
      payload,
    );

    return res.status(200).json({
      success: true,
      message: "Focus session paused",
      data: session,
    });
  } catch (error) {
    return next(error);
  }
};

export const resumeFocusSessionController = async (
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = resumeFocusSessionSchema.parse(req.body ?? {});
    const session = await resumeFocusSessionService(
      req.params.id,
      userId,
      payload,
    );

    return res.status(200).json({
      success: true,
      message: "Focus session resumed",
      data: session,
    });
  } catch (error) {
    return next(error);
  }
};

export const completeFocusSessionController = async (
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = completeFocusSessionSchema.parse(req.body);
    const session = await completeFocusSessionService(
      req.params.id,
      userId,
      payload,
    );

    return res.status(200).json({
      success: true,
      message:
        session.status === "COMPLETED"
          ? "Focus session recorded"
          : "Focus session cancelled",
      data: session,
    });
  } catch (error) {
    return next(error);
  }
};
