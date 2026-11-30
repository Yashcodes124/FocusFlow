import type {
  Content,
  FunctionCall,
  FunctionDeclaration,
  Part,
} from "@google/genai";
import type {
  AssistantActionRecord,
  AssistantResponsePayload,
} from "../../../shared/types/assistant.js";
import { classifyGeminiError, getGeminiClient } from "../lib/gemini.js";
import {
  buildAssistantSystemInstruction,
  buildFallbackAssistantReply,
  extractMutatedEntities,
  normalizeAssistantHistory,
  type AssistantRequestInput,
} from "../validators/assistant.validator.js";
import {
  executeAssistantToolCall,
  getAssistantFunctionDeclarations,
} from "./assistantTools.js";

/**
 * Strictly pinned to gemini-3.8-flash for free-tier compatibility.
 */
export const AI_ASSISTANT_MODEL = "gemini-3.8-flash";

const MAX_TOOL_ROUNDS = 5;
const MAX_CALLS_PER_ROUND = 8;

export interface AssistantModelTurnParams {
  model: string;
  contents: Content[];
  systemInstruction: string;
  functionDeclarations: FunctionDeclaration[];
}

export interface AssistantModelTurnResult {
  text?: string;
  functionCalls?: FunctionCall[];
  candidateContent?: Content;
}

export type AssistantModelRunner = (
  params: AssistantModelTurnParams,
) => Promise<AssistantModelTurnResult>;

let testAssistantRunnerOverride: AssistantModelRunner | null = null;

/**
 * Test-only hook for injecting a deterministic Gemini tool-calling runner in unit/integration tests.
 */
export function setAssistantRunnerForTest(
  runner: AssistantModelRunner | null,
): void {
  testAssistantRunnerOverride = runner;
}

async function runGeminiAssistantTurn(
  params: AssistantModelTurnParams,
): Promise<AssistantModelTurnResult> {
  const ai = getGeminiClient("AI assistant");
  const response = await ai.models.generateContent({
    model: params.model,
    contents: params.contents,
    config: {
      systemInstruction: params.systemInstruction,
      tools: [{ functionDeclarations: params.functionDeclarations }],
    },
  });

  const candidateContent = response.candidates?.[0]?.content;
  const candidateCalls = candidateContent?.parts
    ?.map((part) => part.functionCall)
    .filter((fc): fc is FunctionCall => Boolean(fc && fc.name));

  const functionCalls =
    response.functionCalls && response.functionCalls.length > 0
      ? response.functionCalls
      : candidateCalls && candidateCalls.length > 0
        ? candidateCalls
        : undefined;

  return {
    text: response.text,
    functionCalls,
    candidateContent,
  };
}

export async function runAssistantService(
  userId: string,
  input: AssistantRequestInput,
): Promise<AssistantResponsePayload> {
  const now = new Date();
  const todayIsoDate = now.toISOString().slice(0, 10);
  const timezone = input.timezone || "UTC";

  const systemInstruction = buildAssistantSystemInstruction({
    todayIsoDate,
    nowIso: now.toISOString(),
    timezone,
    currentRoute: input.currentRoute,
  });

  const functionDeclarations = getAssistantFunctionDeclarations();
  const history = normalizeAssistantHistory(input.history);

  const contents: Content[] = [
    ...history.map((turn): Content => ({
      role: turn.role === "assistant" ? "model" : "user",
      parts: [{ text: turn.text }],
    })),
    {
      role: "user",
      parts: [{ text: input.message }],
    },
  ];

  const runner = testAssistantRunnerOverride ?? runGeminiAssistantTurn;
  const actions: AssistantActionRecord[] = [];
  let finalText = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let turnResult: AssistantModelTurnResult;
    try {
      turnResult = await runner({
        model: AI_ASSISTANT_MODEL,
        contents,
        systemInstruction,
        functionDeclarations,
      });
    } catch (error) {
      throw classifyGeminiError(error, "AI assistant");
    }

    const calls = turnResult.functionCalls?.slice(0, MAX_CALLS_PER_ROUND) ?? [];
    if (calls.length === 0) {
      finalText = (turnResult.text ?? "").trim();
      break;
    }

    // Preserve the model's exact candidate content (including thoughtSignature & functionCall parts)
    const modelTurnContent: Content = turnResult.candidateContent ?? {
      role: "model",
      parts: calls.map((call): Part => ({ functionCall: call })),
    };
    contents.push(modelTurnContent);

    const responseParts: Part[] = [];
    for (const call of calls) {
      const toolName = call.name ?? "";
      const execution = await executeAssistantToolCall(
        toolName,
        (call.args as Record<string, unknown> | undefined) ?? {},
        { userId, timezone },
      );

      actions.push({
        tool: toolName || "unknown",
        entity: execution.entity,
        mutated: execution.mutated,
        status: execution.ok ? "ok" : "error",
        summary: execution.summary,
      });

      responseParts.push({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name: toolName,
          response: execution.ok
            ? { result: execution.data }
            : { error: execution.error ?? execution.summary },
        },
      });
    }

    contents.push({
      role: "user",
      parts: responseParts,
    });

    // If this was the final allowed tool round, request one final text confirmation without further tool calls
    if (round === MAX_TOOL_ROUNDS - 1) {
      try {
        const closingTurn = await runner({
          model: AI_ASSISTANT_MODEL,
          contents,
          systemInstruction,
          functionDeclarations,
        });
        finalText = (closingTurn.text ?? "").trim();
      } catch (error) {
        throw classifyGeminiError(error, "AI assistant");
      }
    }
  }

  const reply = finalText || buildFallbackAssistantReply(actions);
  const mutatedEntities = extractMutatedEntities(actions);

  return {
    reply,
    model: AI_ASSISTANT_MODEL,
    actions,
    mutatedEntities,
  };
}
