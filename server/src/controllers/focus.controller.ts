import type { NextFunction, Request, Response } from "express";
import { Errors } from "../lib/errors.js";
import {
  abandonServerFocusSessionService,
  ActiveFocusSessionConflictError,
  completeFocusSessionService,
  completeServerFocusSessionService,
  getActiveFocusSessionService,
  getFocusOverviewService,
  getLatestTaskContextSnapshotService,
  pauseFocusSessionService,
  pauseServerFocusSessionService,
  resumeFocusSessionService,
  resumeServerFocusSessionService,
  startFocusSessionService,
  startServerFocusSessionService,
} from "../services/focus.service.js";
import { timerStreamService } from "../services/timerStreamService.js";
import {
  abandonServerFocusSessionSchema,
  completeFocusSessionSchema,
  completeServerFocusSessionSchema,
  pauseFocusSessionSchema,
  pauseServerFocusSessionSchema,
  resumeFocusSessionSchema,
  resumeServerFocusSessionSchema,
  startFocusSessionSchema,
  startServerFocusSessionSchema,
  uuidParamSchema,
} from "../validators/focus.validator.js";

// --- Phase 1B Server-Authoritative Focus Controllers ---

export const getActiveFocusSessionController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const session = await getActiveFocusSessionService(userId);
    return res.status(200).json({
      success: true,
      data: { session },
      session,
    });
  } catch (error) {
    return next(error);
  }
};

export const startServerFocusSessionController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = startServerFocusSessionSchema.parse(req.body ?? {});
    const session = await startServerFocusSessionService(userId, payload);

    return res.status(201).json({
      success: true,
      message: "Focus session started",
      data: { session },
      session,
    });
  } catch (error) {
    if (error instanceof ActiveFocusSessionConflictError) {
      return res.status(409).json({
        success: false,
        code: error.code,
        message: error.message,
        error: error.message,
        activeSession: error.activeSession,
      });
    }
    return next(error);
  }
};

export const pauseServerFocusSessionController = async (
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const sessionId = uuidParamSchema.parse(req.params.id);
    const payload = pauseServerFocusSessionSchema.parse(req.body);
    const result = await pauseServerFocusSessionService(
      sessionId,
      userId,
      payload,
    );

    return res.status(200).json({
      success: true,
      message: "Focus session paused",
      data: result,
      ...result,
    });
  } catch (error) {
    return next(error);
  }
};

export const resumeServerFocusSessionController = async (
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const sessionId = uuidParamSchema.parse(req.params.id);
    const payload = resumeServerFocusSessionSchema.parse(req.body);
    const session = await resumeServerFocusSessionService(
      sessionId,
      userId,
      payload,
    );

    return res.status(200).json({
      success: true,
      message: "Focus session resumed",
      data: { session },
      session,
    });
  } catch (error) {
    return next(error);
  }
};

export const completeServerFocusSessionController = async (
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const sessionId = uuidParamSchema.parse(req.params.id);
    const payload = completeServerFocusSessionSchema.parse(req.body);
    const result = await completeServerFocusSessionService(
      sessionId,
      userId,
      payload,
    );

    return res.status(200).json({
      success: true,
      message: "Focus session completed",
      data: result,
      ...result,
    });
  } catch (error) {
    return next(error);
  }
};

export const abandonServerFocusSessionController = async (
  req: Request<{ id: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const sessionId = uuidParamSchema.parse(req.params.id);
    const payload = abandonServerFocusSessionSchema.parse(req.body);
    const result = await abandonServerFocusSessionService(
      sessionId,
      userId,
      payload,
    );

    return res.status(200).json({
      success: true,
      message: "Focus session abandoned",
      data: result,
      ...result,
    });
  } catch (error) {
    return next(error);
  }
};

export const getLatestTaskContextController = async (
  req: Request<{ taskId: string }>,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const taskId = uuidParamSchema.parse(req.params.taskId);
    const snapshot = await getLatestTaskContextSnapshotService(taskId, userId);

    return res.status(200).json({
      success: true,
      data: { snapshot },
      snapshot,
    });
  } catch (error) {
    return next(error);
  }
};

// --- Legacy Backward-Compatible Focus Controllers ---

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
