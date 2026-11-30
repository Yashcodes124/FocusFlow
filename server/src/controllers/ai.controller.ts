import type { NextFunction, Request, Response } from "express";
import { Errors } from "../lib/errors.js";
import {
  decomposeTaskGoalService,
  universalBreakdownService,
} from "../services/ai.service.js";
import { runAssistantService } from "../services/assistant.service.js";
import {
  aiUniversalBreakdownRequestSchema,
  decomposeTaskRequestSchema,
} from "../validators/ai.validator.js";
import { assistantRequestSchema } from "../validators/assistant.validator.js";

export const decomposeTaskController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = decomposeTaskRequestSchema.parse(req.body);
    const result = await decomposeTaskGoalService(userId, payload);

    return res.status(payload.autoCreate ? 201 : 200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

export const universalBreakdownController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = aiUniversalBreakdownRequestSchema.parse(req.body);
    const result = await universalBreakdownService(payload);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

export const assistantController = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) throw Errors.unauthorized();

    const payload = assistantRequestSchema.parse(req.body);
    const result = await runAssistantService(userId, payload);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};
