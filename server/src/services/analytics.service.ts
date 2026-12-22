import { getGeminiApiKey, getGeminiClient } from "../lib/gemini.js";
import {
  getFocusSessionHourlyAggregates,
  getRecentFocusAggregate,
} from "../repositories/analytics.repository.js";
import {
  buildDeterministicDailyBriefing,
  computeEnergyProfile,
  sanitizeTimeZone,
  type EnergyProfileResult,
} from "../utils/energyEngine.js";

export const DAILY_BRIEFING_MODEL = "gemini-3.5-flash-lite";

export interface DailyBriefingResult {
  briefing: string;
  source: "gemini" | "deterministic";
  model: string | null;
  generatedAt: string;
  cognitiveCapacityScore: number;
  recommendedSessionLength: 25 | 50;
}

export async function getEnergyProfileService(
  userId: string,
  timeZone?: string,
): Promise<EnergyProfileResult> {
  const safeTz = sanitizeTimeZone(timeZone);
  const now = new Date();
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [hourlyRows30d, recent7d] = await Promise.all([
    getFocusSessionHourlyAggregates(userId, thirtyDaysAgo),
    getRecentFocusAggregate(userId, sevenDaysAgo),
  ]);

  return computeEnergyProfile({
    hourlyRows30d,
    recent7d,
    timeZone: safeTz,
    now,
  });
}

export async function generateDailyBriefingService(
  userId: string,
  timeZone?: string,
): Promise<DailyBriefingResult> {
  const profile = await getEnergyProfileService(userId, timeZone);
  const generatedAt = new Date().toISOString();

  const fallback = (): DailyBriefingResult => ({
    briefing: buildDeterministicDailyBriefing(profile),
    source: "deterministic",
    model: null,
    generatedAt,
    cognitiveCapacityScore: profile.cognitiveCapacityScore,
    recommendedSessionLength: profile.recommendedSessionLength,
  });

  if (!getGeminiApiKey()) {
    return fallback();
  }

  try {
    const ai = getGeminiClient();
    const prompt = [
      "Summarize this user's 30-day focus energy pattern into a calm, practical 2–3 sentence daily work briefing.",
      "Do not invent stats; reference only the numbers provided.",
      `Cognitive capacity score: ${profile.cognitiveCapacityScore}/100 (${profile.capacityBand})`,
      `Burnout risk: ${profile.burnoutRisk}`,
      `7-day completion rate: ${profile.recent7dCompletionRate}%`,
      `Average uninterrupted block: ${profile.avgFocusDurationMinutes} minutes`,
      `Focus streak: ${profile.focusStreakDays} days`,
      `Peak window: ${profile.peakWindow ? `${profile.peakWindow.label} (${profile.peakWindow.completionRate}% completion)` : "not yet identified"}`,
      `Slump window: ${profile.slumpWindow ? `${profile.slumpWindow.label} (${profile.slumpWindow.completionRate}% completion)` : "none detected"}`,
      `Current recommended preset: ${profile.recommendedSessionLength} minutes`,
      `30-day logged sessions: ${profile.totalSessions30d} (${profile.completedSessions30d} completed, ${profile.abandonedSessions30d} cancelled)`,
    ].join("\n");

    const response = await ai.models.generateContent({
      model: DAILY_BRIEFING_MODEL,
      contents: prompt,
      config: {
        systemInstruction:
          "You are FocusFlow's concise energy coach. Write 2–3 crisp, direct sentences in plain text (no markdown, no bullets, no emojis, no hype). Focus on concrete scheduling advice based strictly on the provided focus telemetry.",
      },
    });

    const text = response.text?.trim();
    if (!text) {
      return fallback();
    }

    return {
      briefing: text,
      source: "gemini",
      model: DAILY_BRIEFING_MODEL,
      generatedAt,
      cognitiveCapacityScore: profile.cognitiveCapacityScore,
      recommendedSessionLength: profile.recommendedSessionLength,
    };
  } catch {
    // Graceful fallback when key is invalid, quota exceeded, or upstream unreachable
    return fallback();
  }
}
