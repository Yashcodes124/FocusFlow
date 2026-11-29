import { apiClient } from "../../../lib/api";
import { getBrowserTimezone } from "../../../utils/dates";

export interface HourlyPerformanceBucket {
  hour: number;
  label: string;
  completionRate: number;
  completedSessions: number;
  abandonedSessions: number;
  totalSessions: number;
  deepWorkMinutes: number;
}

export interface EnergyWindow {
  startHour: number;
  endHour: number;
  label: string;
  completionRate: number;
  deepWorkMinutes: number;
  sessions: number;
}

export type CapacityBand = "CALIBRATING" | "RECOVERY" | "STEADY" | "PEAK";
export type BurnoutRisk = "LOW" | "MODERATE" | "HIGH";

export interface DailyFocusPoint {
  date: string;
  dayLabel: string;
  focusMinutes: number;
  focusHours: number;
  completedSessions: number;
  active: boolean;
}

export interface ConsistencyDayCell {
  date: string;
  dayLabel: string;
  focusMinutes: number;
  completedSessions: number;
  intensity: 0 | 1 | 2 | 3 | 4;
}

export interface EnergyProfile {
  cognitiveCapacityScore: number;
  capacityBand: CapacityBand;
  burnoutRisk: BurnoutRisk;
  hourlyPerformance: HourlyPerformanceBucket[];
  peakWindow: EnergyWindow | null;
  slumpWindow: EnergyWindow | null;
  recommendedSessionLength: 25 | 50;
  currentHour: number;
  isInPeakWindow: boolean;
  isInSlumpWindow: boolean;
  highAbandonmentRisk: boolean;
  currentHourCompletionRate: number | null;
  recent7dCompletionRate: number;
  recent7dAbandonedRate: number;
  avgFocusDurationMinutes: number;
  focusStreakDays: number;
  longestStreak30d: number;
  activeDaysLast7d: number;
  weeklyFocusHours: number;
  totalFocusHours30d: number;
  weeklyFocusSeries: DailyFocusPoint[];
  consistencyHeatmap28d: ConsistencyDayCell[];
  totalSessions30d: number;
  completedSessions30d: number;
  abandonedSessions30d: number;
  totalDeepWorkMinutes30d: number;
  hasEnoughData: boolean;
  actionableInsight: string;
}

export interface DailyBriefingResponse {
  briefing: string;
  source: "gemini" | "deterministic";
  model: string | null;
  generatedAt: string;
  cognitiveCapacityScore: number;
  recommendedSessionLength: 25 | 50;
}

export const analyticsService = {
  async getEnergyProfile(): Promise<EnergyProfile> {
    const res = await apiClient.get<{ success: true; data: EnergyProfile }>(
      "/analytics/energy-profile",
      { params: { timezone: getBrowserTimezone() } },
    );
    return res.data.data;
  },

  async generateDailyBriefing(): Promise<DailyBriefingResponse> {
    const res = await apiClient.post<{
      success: true;
      data: DailyBriefingResponse;
    }>("/analytics/daily-briefing", {
      timezone: getBrowserTimezone(),
    });
    return res.data.data;
  },
};
