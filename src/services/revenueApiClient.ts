import type { SupabaseClient } from "@supabase/supabase-js";

export type RevenueApiOptions = {
  method?: "GET" | "POST";
  body?: unknown;
};

export async function revenueApiRequest<T>(
  supabase: SupabaseClient,
  path: string,
  options: RevenueApiOptions = {},
): Promise<T> {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!session?.access_token) throw new Error("Session Flowtym absente ou expirée.");

  const baseUrl = (supabase as any).supabaseUrl as string;
  const apiKey = (supabase as any).supabaseKey as string;
  const response = await fetch(`${baseUrl}/functions/v1/revenue-api${path.startsWith("/") ? path : `/${path}`}`, {
    method: options.method ?? "GET",
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      apikey: apiKey,
      "Content-Type": "application/json",
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) {
    const details = Array.isArray(payload?.details) ? ` : ${payload.details.join(" ; ")}` : "";
    const message = (payload?.error || `Revenue API HTTP ${response.status}`) + details;
    throw new Error(message);
  }
  return payload as T;
}

export const listRevenueHotels = (supabase: SupabaseClient) =>
  revenueApiRequest<{ ok: true; data: unknown[] }>(supabase, "/hotels");

export const getHotelRates = (supabase: SupabaseClient, hotelId: string, from: string, to: string) =>
  revenueApiRequest<{ ok: true; data: unknown[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/rates?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );

export const getHotelEvents = (supabase: SupabaseClient, hotelId: string, from: string, to: string) =>
  revenueApiRequest<{ ok: true; data: unknown[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );

export const submitRevenueDecision = (
  supabase: SupabaseClient,
  hotelId: string,
  decision: { rateIntelligenceId: string; action: "accept" | "modify" | "reject"; appliedRate?: number; appliedMinStay?: number; reasonCode?: string; reasonText?: string },
) => revenueApiRequest<{ ok: true; data: unknown }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/decisions`, { method: "POST", body: decision },
);

export type BaselineForecastRunResult = {
  modelName: string;
  modelVersion: string;
  forecastRunId: string;
  datesRequested: number;
  datesForecast: number;
  skippedForInsufficientHistory: number;
};

export const generateBaselineForecast = (supabase: SupabaseClient, hotelId: string, startDate: string, endDate: string) =>
  revenueApiRequest<{ ok: true; hotelId: string; asOf: string; models: BaselineForecastRunResult[]; forecastingIsBaselineOnly: true }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/forecasts/baseline`,
    { method: "POST", body: { startDate, endDate } },
  );

export const getHotelForecasts = (supabase: SupabaseClient, hotelId: string, from: string, to: string) =>
  revenueApiRequest<{ ok: true; hotelId: string; from: string; to: string; data: Record<string, unknown>[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/forecasts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );

export const getRecommendationsV2Status = (supabase: SupabaseClient, hotelId: string) =>
  revenueApiRequest<{ ok: true; version: 2 }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/recommendations-v2-status`,
  );

export const getHotelRecommendations = (supabase: SupabaseClient, hotelId: string, from: string, to: string) =>
  revenueApiRequest<{ ok: true; data: Record<string, unknown>[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/recommendations-v2?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );

export const generatePricingRecommendations = (supabase: SupabaseClient, hotelId: string, startDate: string, endDate: string) =>
  revenueApiRequest<{ ok: true; generated: number; requiresHumanApproval: true; automaticPublication: false; data: unknown[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/recommendations-v2-generate`,
    { method: "POST", body: { startDate, endDate } },
  );

/**
 * Indicateurs de réservation et écart au budget, calculés côté serveur par le référentiel KPI
 * sur la source de réservations de référence (PMS). `performance.partial === true` : aucune
 * source complète, ne rien afficher comme performance de l'hôtel. Contrat : docs/IMPORTED_DATA_IN_ENGINE.md §5.
 */
export type PerformanceSummaryResponse = {
  ok: true;
  hotelId: string;
  from: string;
  to: string;
  asOf: string;
  importedTables: "available" | "table_absent_migration_not_applied";
  sources: import("../../supabase/functions/revenue-api/_shared/importedData").ReservationSourceReport;
  performance: import("../../supabase/functions/revenue-api/_shared/importedData").ReservationPerformance;
  realised: import("../../supabase/functions/revenue-api/_shared/importedData").RealisedPerformance;
  budget: import("../../supabase/functions/revenue-api/_shared/importedData").BudgetComparison[];
  /** Carnet brut et carnet attendu (docs/EXPECTED_ON_THE_BOOKS.md). Absent des réponses d'une Edge Function plus ancienne. */
  expectedOnTheBooks?: (import("../../supabase/functions/revenue-api/_shared/expectedOnTheBooks").ExpectedOnTheBooksSummary & {
      /** Propositions de restriction de séjour (docs/RECOMMENDATION_ENGINE.md §12) : à valider, jamais envoyées. */
      restrictionAdvice?: import("../../supabase/functions/revenue-api/_shared/restrictionAdvisor").RestrictionAdvice;
    })
    | { status: "unavailable"; reason: string; sourceSystem: null; perimeter: null; result: null };
};

export const getPerformanceSummary = (supabase: SupabaseClient, hotelId: string, from: string, to: string, referenceSource?: string) =>
  revenueApiRequest<PerformanceSummaryResponse>(
    supabase,
    `/hotels/${encodeURIComponent(hotelId)}/performance-summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}` +
      (referenceSource ? `&referenceSource=${encodeURIComponent(referenceSource)}` : ""),
  );

export const saveHotelRevenueParameters = (supabase: SupabaseClient, hotelId: string, parameters: Record<string, unknown>) =>
  revenueApiRequest<{ ok: true; data: unknown }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/parameters`, { method: "POST", body: parameters },
  );

export const updateHotelCoordinates = (
  supabase: SupabaseClient,
  hotelId: string,
  payload: { lat: number | null; lng: number | null },
) => revenueApiRequest<{ ok: true; data: { hotel_id: string; lat: number | null; lng: number | null } }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/location`, { method: "POST", body: payload },
);

export const getHistoricalImportV2Status = (supabase: SupabaseClient, hotelId: string) =>
  revenueApiRequest<{ ok: true; version: 2 }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/historical-import-v2-status`,
  );

export const importHotelHistoricalRows = (
  supabase: SupabaseClient,
  hotelId: string,
  payload: { fileName?: string; fileSizeBytes?: number; sourceName: string; detectedColumns?: string[]; rows: Record<string, unknown>[]; snapshots?: Record<string, unknown>[] },
) => revenueApiRequest<{ ok: true; importId: string; imported: number; snapshotsImported: number }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/historical-import-v2`, { method: "POST", body: payload },
);

export const getHotelBacktests = (supabase: SupabaseClient, hotelId: string) =>
  revenueApiRequest<{ ok: true; data: unknown[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/backtests`,
  );

export const evaluateForecastBacktest = (supabase: SupabaseClient, hotelId: string, forecastRunId: string) =>
  revenueApiRequest<{ ok: true; data: unknown }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/backtests/evaluate`,
    { method: "POST", body: { forecastRunId } },
  );

export const scoreHotelEventImpact = (supabase: SupabaseClient, hotelId: string, occurrenceId: string) =>
  revenueApiRequest<{ ok: true; data: unknown; requiresHumanValidation: true; driveTimeCalculated: false; extraNightsCalculated: false }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/events/score`,
    { method: "POST", body: { occurrenceId } },
  );

export const ingestReservationSnapshots = (
  supabase: SupabaseClient,
  hotelId: string,
  snapshots: Record<string, unknown>[],
) => revenueApiRequest<{ ok: true; inserted: number; data: unknown[] }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/reservation-snapshots`,
  { method: "POST", body: { snapshots } },
);

export const runWalkForwardBacktest = (
  supabase: SupabaseClient,
  hotelId: string,
  startDate: string,
  endDate: string,
  horizonDays: number,
  minimumSamples = 3,
) => revenueApiRequest<{ ok: true; horizonDays: number; rollingOrigin: true; models: unknown[]; comparison: Record<string, unknown> }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/backtests/walk-forward`,
  { method: "POST", body: { startDate, endDate, horizonDays, minimumSamples } },
);

export const decideHotelEventImpact = (
  supabase: SupabaseClient,
  hotelId: string,
  occurrenceId: string,
  action: "validate" | "dismiss",
  reasonCode: string,
  reasonText?: string,
) => revenueApiRequest<{ ok: true; data: unknown; auditAppended: true }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/events/decisions`,
  { method: "POST", body: { occurrenceId, action, reasonCode, reasonText } },
);

export const createPriceExperiment = (supabase: SupabaseClient, hotelId: string, experiment: Record<string, unknown>) =>
  revenueApiRequest<{ ok: true; data: unknown; randomizationVerified: false }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/price-experiments`,
    { method: "POST", body: experiment },
  );

export const ingestPriceExperimentObservations = (
  supabase: SupabaseClient,
  hotelId: string,
  observations: Record<string, unknown>[],
) => revenueApiRequest<{ ok: true; inserted: number; data: unknown[] }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/price-experiment-observations`,
  { method: "POST", body: { observations } },
);

export const ingestDemandCensoringObservations = (
  supabase: SupabaseClient,
  hotelId: string,
  observations: Record<string, unknown>[],
) => revenueApiRequest<{ ok: true; inserted: number; data: unknown[] }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/demand-censoring-observations`,
  { method: "POST", body: { observations } },
);

export const estimateHotelPriceElasticity = (supabase: SupabaseClient, hotelId: string, experimentId: string) =>
  revenueApiRequest<{ ok: true; status: string; estimate: unknown; persisted: boolean }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/elasticity/estimate`,
    { method: "POST", body: { experimentId } },
  );

export const getHotelCalibrationRules = (supabase: SupabaseClient, hotelId: string) =>
  revenueApiRequest<{ ok: true; data: unknown[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/calibration-rules`,
  );

export const reviewPriceExperiment = (
  supabase: SupabaseClient,
  hotelId: string,
  experimentId: string,
  action: "verify_randomization" | "complete",
  reasonCode: string,
  evidence?: Record<string, unknown>,
  reasonText?: string,
) => revenueApiRequest<{ ok: true; data: unknown; auditAppended: true }>(
  supabase, `/hotels/${encodeURIComponent(hotelId)}/price-experiments/review`,
  { method: "POST", body: { experimentId, action, reasonCode, evidence, reasonText } },
);

// ---------------------------------------------------------------------------
// Veille événementielle : propositions sourcées (docs/EVENT_INTELLIGENCE.md)
// ---------------------------------------------------------------------------

export type EventSuggestionStatus = "pending" | "approved" | "dismissed";
export type EventSuggestionRow = {
  id: string;
  proposed_event: Record<string, any>;
  source_url: string | null;
  review_status: EventSuggestionStatus;
  review_reason: string | null;
  reviewed_at: string | null;
  published_occurrence_id: string | null;
  created_at: string;
};

export const listEventSuggestions = (supabase: SupabaseClient, hotelId: string, status: EventSuggestionStatus | "all" = "pending") =>
  revenueApiRequest<{ ok: true; canPublish: boolean; data: EventSuggestionRow[] }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/events/suggestions?status=${status}`,
  );

export const submitEventSuggestion = (supabase: SupabaseClient, hotelId: string, proposal: Record<string, unknown>) =>
  revenueApiRequest<{ ok: true; data: { id: string }; nextStep: string }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/events/suggestions`, { method: "POST", body: proposal },
  );

export const publishEventSuggestion = (supabase: SupabaseClient, hotelId: string, suggestionId: string) =>
  revenueApiRequest<{ ok: true; data: { event_id: string; occurrence_id: string; reused_event: boolean } }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/events/suggestions/publish`, { method: "POST", body: { suggestionId } },
  );

export const dismissEventSuggestion = (supabase: SupabaseClient, hotelId: string, suggestionId: string, reason: string) =>
  revenueApiRequest<{ ok: true }>(
    supabase, `/hotels/${encodeURIComponent(hotelId)}/events/suggestions/dismiss`, { method: "POST", body: { suggestionId, reason } },
  );
