import { apiClient } from "../../../lib/api";
import type {
  AutoDeferCandidateDTO,
  AutoDeferResponseDTO,
  CalibrationConfidence,
  CategoryVelocityDTO,
  ChronotypeHourDTO,
  DailyCapacityDTO,
  VelocityProfileDTO,
} from "../../../../../shared/types/calibration";

export type {
  AutoDeferCandidateDTO,
  AutoDeferResponseDTO,
  CalibrationConfidence,
  CategoryVelocityDTO,
  ChronotypeHourDTO,
  DailyCapacityDTO,
  VelocityProfileDTO,
};

export interface AutoDeferResultDTO extends AutoDeferResponseDTO {
  committed: boolean;
  newCapacityPreview?: DailyCapacityDTO;
}

export const calibrationService = {
  async getVelocityProfile(): Promise<VelocityProfileDTO> {
    const res = await apiClient.get<{
      success: true;
      data: VelocityProfileDTO;
    }>("/calibration/profile");
    return res.data.data;
  },

  async recomputeVelocityProfile(): Promise<VelocityProfileDTO> {
    const res = await apiClient.post<{
      success: true;
      message: string;
      data: VelocityProfileDTO;
    }>("/calibration/recompute");
    return res.data.data;
  },

  async getTodayCapacity(): Promise<DailyCapacityDTO> {
    const res = await apiClient.get<{
      success: true;
      data: DailyCapacityDTO;
    }>("/capacity/today");
    return res.data.data;
  },

  async previewAutoDefer(): Promise<AutoDeferResultDTO> {
    const res = await apiClient.post<{
      success: true;
      message: string;
      data: AutoDeferResultDTO;
    }>("/capacity/auto-defer", { dryRun: true });
    return res.data.data;
  },

  async commitAutoDefer(taskIds?: string[]): Promise<AutoDeferResultDTO> {
    const res = await apiClient.post<{
      success: true;
      message: string;
      data: AutoDeferResultDTO;
    }>("/capacity/auto-defer", {
      dryRun: false,
      ...(taskIds && taskIds.length > 0 ? { taskIds } : {}),
    });
    return res.data.data;
  },
};
