import { ThinkingLevel, Type, type Schema } from "@google/genai";
import type {
  CalibrationConfidence,
  VelocityProfileDTO,
} from "../../../shared/types/calibration.js";
import { classifyGeminiError, getGeminiClient } from "../lib/gemini.js";
import {
  countPendingTasksByUser,
  type HydratedTask,
} from "../repositories/task.repository.js";
import {
  listCategoriesByUser,
  listTagsByUser,
} from "../repositories/taxonomy.repository.js";
import {
  applyCalibration,
  getUserVelocityProfile,
  MIN_CALIBRATION_SAMPLES,
} from "./calibration/velocityService.js";
import { createTasksBulkService } from "./task.service.js";
import {
  buildDecomposeSystemInstruction,
  buildDecomposeUserPrompt,
  buildUniversalBreakdownSystemInstruction,
  normalizeIsoDateOnly,
  parseAndNormalizeDecomposeResponse,
  parseAndNormalizeUniversalBreakdownResponse,
  pomodorosToMinutes,
  type AiDecomposeOutput,
  type AiDecomposeSubtask,
  type AiUniversalBreakdownOutput,
  type AiUniversalBreakdownRequest,
  type DecomposeTaskRequest,
  type WorkspaceContextForAi,
} from "../validators/ai.validator.js";

export const AI_DECOMPOSE_MODEL = "gemini-4-hydrogen";

const DECOMPOSE_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    strategySummary: {
      type: Type.STRING,
      description: "Brief 1-sentence breakdown approach for the goal.",
    },
    subtasks: {
      type: Type.ARRAY,
      description: "Ordered list of 3 to 6 concrete subtasks.",
      minItems: "3",
      maxItems: "6",
      items: {
        type: Type.OBJECT,
        properties: {
          title: {
            type: Type.STRING,
            description: "Actionable imperative subtask title.",
          },
          description: {
            type: Type.STRING,
            description: "Concise implementation notes or acceptance criteria.",
          },
          estimatedPomodoros: {
            type: Type.INTEGER,
            description: "Estimated Pomodoro sessions (25m each), integer from 1 to 4.",
          },
          priority: {
            type: Type.STRING,
            enum: ["low", "medium", "high"],
            description: "Task priority level: low, medium, or high.",
          },
          suggestedCategoryId: {
            type: Type.STRING,
            nullable: true,
            description:
              "Matching category UUID from the user's workspace categories, or null if none fit.",
          },
          suggestedDueDate: {
            type: Type.STRING,
            description: "Recommended ISO date string (YYYY-MM-DD).",
          },
        },
        required: [
          "title",
          "description",
          "estimatedPomodoros",
          "priority",
          "suggestedCategoryId",
          "suggestedDueDate",
        ],
      },
    },
  },
  required: ["strategySummary", "subtasks"],
};

export interface DecomposeGeneratorParams {
  model: string;
  systemInstruction: string;
  userPrompt: string;
  workspaceContext: WorkspaceContextForAi;
}

export type DecomposeGenerator = (
  params: DecomposeGeneratorParams,
) => Promise<string | undefined>;

let testGeneratorOverride: DecomposeGenerator | null = null;

/**
 * Test-only hook for injecting a mocked Gemini generator in integration tests.
 */
export function setAiDecomposeGeneratorForTest(
  generator: DecomposeGenerator | null,
): void {
  testGeneratorOverride = generator;
}

async function generateWithGemini({
  model,
  systemInstruction,
  userPrompt,
}: DecomposeGeneratorParams): Promise<string | undefined> {
  const ai = getGeminiClient();
  const useThinkingLevel =
    model.startsWith("gemini-4-") || model.startsWith("gemini-3");
  const response = await ai.models.generateContent({
    model,
    contents: userPrompt,
    config: {
      systemInstruction,
      responseMimeType: "application/json",
      responseSchema: DECOMPOSE_RESPONSE_SCHEMA,
      ...(useThinkingLevel
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
    },
  });
  return response.text;
}

export interface CalibratedAiDecomposeSubtask extends AiDecomposeSubtask {
  calibratedPomodoros: number;
  appliedMultiplier: number;
  calibrationNote: string | null;
}

export interface DecomposeVelocitySummary {
  globalMultiplier: number;
  globalConfidence: CalibrationConfidence;
  globalSampleCount: number;
  peakHours: number[];
  calibratedSubtaskCount: number;
}

export interface DecomposeTaskResult extends Omit<AiDecomposeOutput, "subtasks"> {
  subtasks: CalibratedAiDecomposeSubtask[];
  workspaceContext: {
    pendingTaskCount: number;
    categoriesCount: number;
    tagsCount: number;
  };
  velocitySummary: DecomposeVelocitySummary;
  createdTasks?: HydratedTask[];
}

export function buildVelocityPromptSummary(
  velocityProfile: VelocityProfileDTO,
): string {
  const lines: string[] = ["User's personal focus calibration telemetry:"];

  if (velocityProfile.global.sampleCount >= MIN_CALIBRATION_SAMPLES) {
    lines.push(
      `  - Global velocity multiplier: ${velocityProfile.global.multiplier.toFixed(2)}x (${velocityProfile.global.confidence} confidence across ${velocityProfile.global.sampleCount} tasks).`,
    );
  } else {
    lines.push(
      "  - Global velocity multiplier: cold start (default 1.00x; keep steps small and concrete).",
    );
  }

  const calibratedCategories = velocityProfile.byCategory.filter(
    (c) => c.sampleCount >= MIN_CALIBRATION_SAMPLES,
  );
  if (calibratedCategories.length > 0) {
    const summary = calibratedCategories
      .slice(0, 6)
      .map(
        (c) =>
          `#${c.categoryName}: ${c.multiplier.toFixed(2)}x (${c.sampleCount} samples)`,
      )
      .join(", ");
    lines.push(
      `  - Category velocity multipliers: ${summary}. Break steps smaller for categories with multiplier > 1.25x.`,
    );
  }

  if (velocityProfile.peakHours.length > 0) {
    const formattedHours = velocityProfile.peakHours
      .map((h) => `${String(h).padStart(2, "0")}:00`)
      .join(", ");
    lines.push(`  - Peak focus local hours: ${formattedHours}.`);
  }

  return lines.join("\n");
}

/**
 * Deterministic post-processing for Gemini subtasks: keeps raw `estimatedPomodoros`
 * untouched and applies the user's calibrated category (or global fallback) multiplier
 * via `applyCalibration()` so arithmetic never depends on the LLM.
 */
export function applyVelocityCalibrationToSubtasks(
  subtasks: AiDecomposeSubtask[],
  velocityProfile: VelocityProfileDTO,
  categoryNameById: Map<string, string> = new Map(),
): CalibratedAiDecomposeSubtask[] {
  const categoryVelocityById = new Map(
    velocityProfile.byCategory
      .filter((entry): entry is typeof entry & { categoryId: string } =>
        Boolean(entry.categoryId),
      )
      .map((entry) => [entry.categoryId, entry]),
  );

  return subtasks.map((subtask) => {
    const categoryEntry = subtask.suggestedCategoryId
      ? categoryVelocityById.get(subtask.suggestedCategoryId)
      : undefined;

    const useCategory = Boolean(
      categoryEntry && categoryEntry.sampleCount >= MIN_CALIBRATION_SAMPLES,
    );
    const chosenEntry = useCategory ? categoryEntry! : velocityProfile.global;

    const calibration = applyCalibration(
      subtask.estimatedPomodoros,
      chosenEntry.multiplier,
      chosenEntry.sampleCount,
    );

    let calibrationNote: string | null = null;
    if (calibration.isCalibrated) {
      const roundedBudget = Math.max(
        1,
        Math.round(calibration.calibratedPomodoros),
      );
      const pomodoroWord = roundedBudget === 1 ? "Pomodoro" : "Pomodoros";
      if (useCategory) {
        const rawLabel =
          categoryEntry?.categoryName ||
          (subtask.suggestedCategoryId
            ? categoryNameById.get(subtask.suggestedCategoryId)
            : undefined) ||
          "category";
        const tagLabel = rawLabel.trim().toLowerCase().replace(/\s+/g, "-");
        calibrationNote = `Your #${tagLabel} tasks average ${calibration.appliedMultiplier.toFixed(2)}x estimates -> budget ${roundedBudget} ${pomodoroWord}`;
      } else {
        calibrationNote = `Your focus history averages ${calibration.appliedMultiplier.toFixed(2)}x estimates -> budget ${roundedBudget} ${pomodoroWord}`;
      }
    }

    return {
      ...subtask,
      calibratedPomodoros: calibration.calibratedPomodoros,
      appliedMultiplier: calibration.appliedMultiplier,
      calibrationNote,
    };
  });
}

export async function decomposeTaskGoalService(
  userId: string,
  input: DecomposeTaskRequest,
): Promise<DecomposeTaskResult> {
  const [userCategories, userTags, pendingTaskCount, velocityProfile] =
    await Promise.all([
      listCategoriesByUser(userId),
      listTagsByUser(userId),
      countPendingTasksByUser(userId),
      getUserVelocityProfile(userId),
    ]);

  const todayIsoDate = new Date().toISOString().slice(0, 10);
  const workspaceContext: WorkspaceContextForAi = {
    categories: userCategories.map((c) => ({ id: c.id, name: c.name })),
    tags: userTags.map((t) => ({ id: t.id, name: t.name })),
    pendingTaskCount,
    todayIsoDate,
  };

  const systemInstruction = buildDecomposeSystemInstruction();
  const basePrompt = buildDecomposeUserPrompt(input, workspaceContext);
  const velocityPromptSection = buildVelocityPromptSummary(velocityProfile);
  const userPrompt = `${basePrompt}\n${velocityPromptSection}`;

  const resolvedModel = process.env.GEMINI_MODEL?.trim() || AI_DECOMPOSE_MODEL;
  const generator = testGeneratorOverride ?? generateWithGemini;
  let rawText: string | undefined;
  try {
    rawText = await generator({
      model: resolvedModel,
      systemInstruction,
      userPrompt,
      workspaceContext,
    });
  } catch (error) {
    throw classifyGeminiError(error);
  }

  const validCategoryIds = new Set(userCategories.map((c) => c.id));
  const categoryNameById = new Map(userCategories.map((c) => [c.id, c.name]));
  const fallbackIsoDate = normalizeIsoDateOnly(input.targetDate, todayIsoDate);

  const parsed = parseAndNormalizeDecomposeResponse(
    rawText,
    validCategoryIds,
    fallbackIsoDate,
  );

  const calibratedSubtasks = applyVelocityCalibrationToSubtasks(
    parsed.subtasks,
    velocityProfile,
    categoryNameById,
  );

  let createdTasks: HydratedTask[] | undefined;
  if (input.autoCreate) {
    createdTasks = await createTasksBulkService(
      calibratedSubtasks.map((subtask) => ({
        title: subtask.title,
        description: subtask.description,
        priority: subtask.priority,
        status: "TODO" as const,
        color: "#0F766E",
        categoryId: subtask.suggestedCategoryId,
        dueDate: subtask.suggestedDueDate,
        emailReminderOptIn: false,
        calendarReminderOptIn: false,
        pitfallsToAvoid: [],
        estimatedMinutes: pomodorosToMinutes(subtask.estimatedPomodoros),
        estimatedPomodoros: subtask.estimatedPomodoros,
        isImportant: subtask.priority === "high",
        tagIds: [],
      })),
      userId,
    );
  }

  return {
    strategySummary: parsed.strategySummary,
    subtasks: calibratedSubtasks,
    workspaceContext: {
      pendingTaskCount,
      categoriesCount: userCategories.length,
      tagsCount: userTags.length,
    },
    velocitySummary: {
      globalMultiplier: velocityProfile.global.multiplier,
      globalConfidence: velocityProfile.global.confidence,
      globalSampleCount: velocityProfile.global.sampleCount,
      peakHours: velocityProfile.peakHours,
      calibratedSubtaskCount: calibratedSubtasks.filter(
        (s) => s.calibrationNote !== null,
      ).length,
    },
    ...(createdTasks ? { createdTasks } : {}),
  };
}

const UNIVERSAL_BREAKDOWN_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    strategySummary: {
      type: Type.STRING,
      description: "Concise 1-sentence strategy summary.",
    },
    steps: {
      type: Type.ARRAY,
      minItems: "2",
      maxItems: "6",
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          description: { type: Type.STRING },
          estimatedMinutes: { type: Type.INTEGER },
          priority: {
            type: Type.STRING,
            enum: ["low", "medium", "high"],
          },
        },
        required: ["title", "description", "estimatedMinutes", "priority"],
      },
    },
    suggestedPitfallsToAvoid: {
      type: Type.ARRAY,
      minItems: "1",
      maxItems: "5",
      items: { type: Type.STRING },
    },
  },
  required: ["strategySummary", "steps", "suggestedPitfallsToAvoid"],
};

export async function universalBreakdownService(
  input: AiUniversalBreakdownRequest,
): Promise<AiUniversalBreakdownOutput> {
  const ai = getGeminiClient();
  const resolvedModel = process.env.GEMINI_MODEL?.trim() || AI_DECOMPOSE_MODEL;
  const useThinkingLevel =
    resolvedModel.startsWith("gemini-4-") ||
    resolvedModel.startsWith("gemini-3");

  const systemInstruction = buildUniversalBreakdownSystemInstruction(
    input.contextType,
  );
  const userPrompt = [
    `Context type: ${input.contextType}`,
    ...(input.targetMinutes
      ? [`Target duration window: ${input.targetMinutes} minutes`]
      : []),
    `User input:\n${input.prompt}`,
    "Generate the structured JSON breakdown now.",
  ].join("\n\n");

  let rawText: string | undefined;
  try {
    const response = await ai.models.generateContent({
      model: resolvedModel,
      contents: userPrompt,
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: UNIVERSAL_BREAKDOWN_RESPONSE_SCHEMA,
        ...(useThinkingLevel
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    });
    rawText = response.text;
  } catch (error) {
    throw classifyGeminiError(error);
  }

  return parseAndNormalizeUniversalBreakdownResponse(rawText);
}
