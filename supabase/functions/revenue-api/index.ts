import { withSupabase } from "npm:@supabase/server@1";
import {
  applyOnTheBooksFloor, calculateForecastMetrics, calculateHaversineKm, latestHotelOnTheBooks, selectForecastTrainingRows, summarizeForecastSamples,
} from "./_shared/forecast.ts";
import { estimatePairedPriceElasticity } from "./_shared/priceElasticity.ts";
import { ENGINE_VERSION, generateRoomTypeRecommendations, parsePricingConfig } from "./_shared/pricingEngine.ts";
import { schoolZoneForCity } from "./_shared/frenchCalendar.ts";
import { normalizeCountry, normalizeEventTitle, validateEventSuggestion } from "./_shared/eventSuggestion.ts";
import {
  buildDailyActuals, buildReservationSourceReport, compareWithBudget, deriveReservationSnapshots, selectComparableCompetitorRates,
  selectMarketDemandObservations, selectReservationSnapshotOrigin, summarizeRealisedHistory, summarizeReservationPerformance,
} from "./_shared/importedData.ts";
import { handleIntegrationApi } from "./_shared/connectivity/integrationApi.ts";
import { readAllPages, truncatedReadMessage } from "./_shared/pagedRead.ts";
import { loadReservationWindow } from "./_shared/reservationWindow.ts";
import { summarizeExpectedOnTheBooks } from "./_shared/expectedOnTheBooks.ts";
import { adviseStayRestrictions } from "./_shared/restrictionAdvisor.ts";
import { supabaseIntegrationStore } from "./_shared/connectivity/supabaseIntegrationStore.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, idempotency-key, x-flowtym-client",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

type Profile = { id: string; organization_id: string | null; role: string; email: string | null };
type Hotel = { id: string; organization_id: string; name: string; room_count: number | null; timezone: string; currency: string; rate_floor: number | null; rate_ceiling: number | null; max_rate_change_pct: number | null; lat: number | null; lng: number | null; segment: string | null; city?: string | null; country?: string | null };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: cors });

const fail = (message: string, status = 400, details?: unknown) =>
  json({ ok: false, error: message, ...(details === undefined ? {} : { details }) }, status);

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const isDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + "T00:00:00Z"));

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (values: number[], q: number): number | null => {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};
const addDays = (iso: string, days: number) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const eachDate = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to && out.length <= 366; d = addDays(d, 1)) out.push(d);
  return out;
};
const dateRange = (url: URL) => {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!from || !to || !isDate(from) || !isDate(to) || from > to) return null;
  const days = (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000;
  return days <= 365 ? { from, to } : null;
};

async function getProfile(supabase: any, userId: string): Promise<Profile | null> {
  const { data, error } = await supabase
    .from("users").select("id,organization_id,role,email").eq("id", userId).maybeSingle();
  if (error || !data) return null;
  return data as Profile;
}

async function getHotel(supabase: any, hotelId: string): Promise<Hotel | null> {
  const { data, error } = await supabase
    .from("hotels")
    .select("id,organization_id,name,room_count,timezone,currency,rate_floor,rate_ceiling,max_rate_change_pct,lat,lng,segment,city,country")
    .eq("id", hotelId).maybeSingle();
  if (error || !data) return null;
  return data as Hotel;
}

/**
 * Les tables de la migration 20261211170000 (import et saisie manuelle) peuvent ne pas
 * exister sur un environnement où elle n'est pas encore appliquée : la lecture est alors
 * signalée comme indisponible, sans faire échouer le calcul.
 */
function isMissingRelation(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === "42P01" || error.code === "PGRST205" || /does not exist|schema cache/i.test(error.message ?? ""));
}

/**
 * Plafonds explicites des lectures paginées (readAllPages) : au-delà, la route refuse de
 * calculer (413) au lieu de travailler sur une partie des données. Supabase coupe sinon
 * chaque réponse à 1 000 lignes sans erreur (réglage « Max rows »).
 */
const IMPORTED_SOURCE_MAX_ROWS = 200_000;
const ENGINE_SOURCE_MAX_ROWS = 200_000;
const HISTORY_MAX_ROWS = 50_000;

/** readAllPages présenté comme une réponse supabase-js ({ data, error }) + drapeau `truncated`. */
async function pagedQuery(build: () => any, maxRows: number) {
  const r = await readAllPages(build, { maxRows });
  return { data: r.rows as any[], error: r.error, truncated: r.status === "truncated", maxRows };
}

/**
 * Carnet hôtel par nuitée pour le plancher de prévision : photos de carnet
 * « hôtel entier » importées, remplacées nuit par nuit par le carnet reconstitué
 * des réservations de la source de référence quand il existe (même règle que le moteur).
 * Capacité : dernière capacité vendable déclarée pour la nuitée, sinon parc de l'hôtel.
 */
async function loadForecastOnTheBooks(supabase: any, hotel: Hotel, start: string, end: string, asOf: string) {
  const [snapshotResult, inventoryResult, paramsResult] = await Promise.all([
    readAllPages(() => supabase.from("hotel_reservation_snapshots")
      .select("id,room_type_id,segment,channel,stay_date,snapshot_at,rooms_otb,source_system")
      .eq("hotel_id", hotel.id).is("room_type_id", null).is("segment", null).is("channel", null)
      .in("source_status", ["live", "imported"]).gte("stay_date", start).lte("stay_date", end).lte("snapshot_at", asOf)
      .order("snapshot_at", { ascending: false }).order("id"), { maxRows: IMPORTED_SOURCE_MAX_ROWS }),
    readAllPages(() => supabase.from("hotel_inventory_snapshots")
      .select("id,stay_date,snapshot_at,total_rooms,sellable_rooms")
      .eq("hotel_id", hotel.id).is("room_type_id", null).in("source_status", ["live", "imported"])
      .gte("stay_date", start).lte("stay_date", end).lte("snapshot_at", asOf)
      .order("snapshot_at", { ascending: false }).order("id"), { maxRows: IMPORTED_SOURCE_MAX_ROWS }),
    supabase.from("hotel_parameters_profiles").select("demand_thresholds").eq("hotel_id", hotel.id).maybeSingle(),
  ]);
  const truncated = snapshotResult.status === "truncated" ? truncatedReadMessage("Photos de carnet hôtel", snapshotResult.maxRows)
    : inventoryResult.status === "truncated" ? truncatedReadMessage("Photos d'inventaire hôtel", inventoryResult.maxRows) : null;
  const error = truncated ?? snapshotResult.error?.message ?? inventoryResult.error?.message ?? null;
  if (error) return { error, byDate: new Map(), capacityFor: (_d: string) => null as number | null, origin: "none", capacitySource: "none" };
  const configuredReference = typeof paramsResult.data?.demand_thresholds?.pricing_v1?.reservation_reference_source_system === "string"
    ? paramsResult.data.demand_thresholds.pricing_v1.reservation_reference_source_system : null;
  // Tout l'historique compacté (sinceIso null) : même résultat qu'avant sur l'historique brut,
  // sans relire chaque réservation à chaque export.
  const events = await loadReservationWindow(supabase, hotel.id, { startDate: start, endDate: end, asOf, sinceIso: null });
  if (events.status === "error" || events.status === "truncated") {
    // Avant : une lecture en échec ou tronquée faisait silencieusement retomber sur les photos importées.
    return { error: events.error.message, byDate: new Map(), capacityFor: (_d: string) => null as number | null, origin: "none", capacitySource: "none" };
  }
  let derivedRows: any[] = [];
  if (events.status === "ok") {
    const report = buildReservationSourceReport(events.window.events, asOf, configuredReference, events.window.sourceStats);
    if (report.referenceSource) {
      derivedRows = deriveReservationSnapshots(events.window.events, {
        asOf, referenceSource: report.referenceSource, dates: eachDate(start, end), roomTypeIds: [], hotelCurrency: hotel.currency,
        exports: events.window.exports,
      }).rows;
    }
  }
  const selection = selectReservationSnapshotOrigin(snapshotResult.rows as any[], derivedRows);
  const byDate = latestHotelOnTheBooks(selection.rows as any[], asOf);
  const capacityByDate = new Map<string, number>();
  for (const row of inventoryResult.rows as any[]) {
    if (capacityByDate.has(row.stay_date)) continue; // tri décroissant : la première ligne est la plus récente
    const cap = numberOrNull(row.sellable_rooms) ?? numberOrNull(row.total_rooms);
    if (cap !== null && cap > 0) capacityByDate.set(row.stay_date, cap);
  }
  const hotelRooms = numberOrNull(hotel.room_count);
  return {
    error: null,
    byDate,
    capacityFor: (d: string) => capacityByDate.get(d) ?? (hotelRooms !== null && hotelRooms > 0 ? hotelRooms : null),
    origin: selection.cellsFromReservations > 0 && selection.cellsFromImportedSnapshots > 0 ? "reservations_and_snapshots"
      : selection.cellsFromReservations > 0 ? "reservations" : byDate.size > 0 ? "snapshots" : "none",
    capacitySource: capacityByDate.size > 0 ? "inventory_snapshots_then_hotel_room_count" : hotelRooms ? "hotel_room_count" : "unknown",
  };
}

function requireManager(profile: Profile) {
  return ["super_admin", "admin", "revenue_manager"].includes(profile.role);
}

/**
 * GET /hotels/{id}/performance-summary?from=&to=[&referenceSource=]
 * - performance : carnet, CA, ADR, TO, durée de séjour, annulations, délai, tirés des
 *   réservations importées, à l'état connu maintenant, dans une seule source complète (PMS) ;
 *   sans elle, rien n'est présenté comme performance globale ;
 * - realised : réalisé des nuitées passées, lu dans l'historique journalier importé ;
 * - budget : écart à l'objectif, sur le réalisé pour les nuitées passées, sinon sur le carnet.
 */
async function performanceSummary(supabase: any, hotel: Hotel, url: URL): Promise<Response> {
  const range = dateRange(url);
  if (!range || eachDate(range.from, range.to).length > 186) return fail("Les paramètres from et to sont obligatoires (maximum 186 jours)");
  const asOf = new Date().toISOString();
  const { data: params } = await supabase.from("hotel_parameters_profiles").select("demand_thresholds").eq("hotel_id", hotel.id).maybeSingle();
  const configuredReference = url.searchParams.get("referenceSource")
    || (typeof params?.demand_thresholds?.pricing_v1?.reservation_reference_source_system === "string"
      ? params.demand_thresholds.pricing_v1.reservation_reference_source_system : null);
  // État courant seulement (since = asOf) : une ligne par réservation qui touche la période.
  const events = await loadReservationWindow(supabase, hotel.id, { startDate: range.from, endDate: range.to, asOf, sinceIso: asOf });
  if (events.status === "error") return fail("Lecture des réservations importées impossible", 400, events.error.message);
  if (events.status === "truncated") return fail(events.error.message, 413);
  const eventRows = events.window.events;
  const budgetResult = await readAllPages(() => supabase.from("hotel_budget_targets")
    .select("id,granularity,period_start,rooms_sold_target,occupancy_target_pct,adr_target,room_revenue_target,currency,source_system,created_at")
    .eq("hotel_id", hotel.id).gte("period_start", range.from.slice(0, 8) + "01").lte("period_start", range.to)
    .order("created_at", { ascending: false }).order("id"), { maxRows: IMPORTED_SOURCE_MAX_ROWS });
  if (budgetResult.status === "truncated") return fail(truncatedReadMessage("Objectifs budgétaires", budgetResult.maxRows), 413);
  if (budgetResult.error && !isMissingRelation(budgetResult.error)) return fail("Lecture du budget impossible", 400, budgetResult.error.message);
  // Réalisé des nuitées passées : historique journalier importé (import historique v2).
  const historyResult = await readAllPages(() => supabase.from("hotel_historical_daily")
    .select("id,stay_date,total_marketable_rooms,available_rooms,out_of_order_rooms,rooms_sold,accommodation_revenue,source_status,updated_at")
    .eq("hotel_id", hotel.id).in("source_status", ["real", "imported"]).gte("stay_date", range.from).lte("stay_date", range.to)
    .order("stay_date").order("id"), { maxRows: HISTORY_MAX_ROWS });
  if (historyResult.status === "truncated") return fail(truncatedReadMessage("Historique réalisé", historyResult.maxRows), 413);
  if (historyResult.error) return fail("Lecture de l'historique réalisé impossible", 400, historyResult.error.message);
  const roomCount = numberOrNull(hotel.room_count);
  const performance = summarizeReservationPerformance(eventRows, {
    asOf, startDate: range.from, endDate: range.to, configuredReference, hotelRoomCount: roomCount, hotelCurrency: hotel.currency,
  });
  const realised = summarizeRealisedHistory(historyResult.rows as any[], { asOf, startDate: range.from, endDate: range.to });
  const expectedOnTheBooks = await expectedOnTheBooksFor(supabase, hotel.id, asOf, range, performance.referenceSource, { withRestrictions: true });
  return json({
    ok: true,
    hotelId: hotel.id,
    ...range,
    asOf,
    importedTables: events.status === "ok" ? "available" : events.status,
    reservationRead: { mode: events.mode, ...events.window.counts },
    sources: buildReservationSourceReport(eventRows, asOf, configuredReference, events.window.sourceStats),
    performance,
    realised,
    budget: compareWithBudget(buildDailyActuals(realised, performance, roomCount), budgetResult.rows as any[], asOf),
    expectedOnTheBooks,
  });
}

/**
 * Carnet attendu (docs/EXPECTED_ON_THE_BOOKS.md) : les taux d'annulation par canal et délai
 * s'estiment sur l'année écoulée d'arrivées en plus de la période ; une lecture en échec ou
 * tronquée rend le bloc indisponible sans faire échouer le reste du résumé.
 */
async function expectedOnTheBooksFor(supabase: any, hotelId: string, asOf: string, range: { from: string; to: string }, referenceSource: string | null, options: { withRestrictions?: boolean } = {}) {
  if (range.to < asOf.slice(0, 10)) return { status: "no_future_nights" as const, sourceSystem: null, perimeter: null, result: null };
  const historyStart = new Date(Date.parse(asOf) - 365 * 86_400_000).toISOString().slice(0, 10);
  const load = await loadReservationWindow(supabase, hotelId, { startDate: historyStart, endDate: range.to, asOf, sinceIso: asOf });
  if (load.status !== "ok") {
    return { status: "unavailable" as const, reason: load.error?.message ?? load.status, sourceSystem: null, perimeter: null, result: null };
  }
  const summary = summarizeExpectedOnTheBooks(load.window.events as any[], { asOf, startDate: range.from, endDate: range.to, referenceSource });
  if (!options.withRestrictions || !summary.sourceSystem) return summary;
  // Propositions de restriction (durée de séjour / conditions) sur la même source : propositions
  // à valider, jamais envoyées (docs/RECOMMENDATION_ENGINE.md §12).
  const own = (load.window.events as any[]).filter((r) => r.source_system === summary.sourceSystem);
  return { ...summary, restrictionAdvice: adviseStayRestrictions(own, { asOf }) };
}

async function handle(req: Request, supabase: any, userId: string): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!["GET", "POST"].includes(req.method)) return fail("Method not allowed", 405);

  const profile = await getProfile(supabase, userId);
  if (!profile) return fail("Profil Flowtym introuvable ou inaccessible", 403);

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/functions\/v1\/revenue-api/, "").replace(/\/$/, "") || "/";
  // Compte technique (n8n, scripts) : uniquement l'API d'intégration v1. La RLS l'empêche déjà de
  // lire ou décider ; ce refus explicite évite qu'il atteigne les routes métier.
  if (profile.role === "integration" && path !== "/health" && !path.startsWith("/v1/")) {
    return fail("Compte d'intégration : seule l'API /v1 est autorisée", 403);
  }
  if (req.method === "GET" && path === "/health") {
    return json({ ok: true, service: "flowtym-revenue-api", userRole: profile.role, timestamp: new Date().toISOString() });
  }
  if (req.method === "GET" && path === "/hotels") {
    const { data, error } = await supabase.from("hotels")
      .select("id,name,group_name,city,country,stars,room_count,timezone,currency,is_active")
      .order("name");
    if (error) return fail("Impossible de charger les hôtels", 400, error.message);
    return json({ ok: true, data });
  }

  // API d'intégration versionnée (Connectivity Hub) : docs/API_REFERENCE.md.
  if (path.startsWith("/v1/")) {
    const res = await handleIntegrationApi({
      method: req.method, path, searchParams: url.searchParams, headers: req.headers, readJson: () => req.json(),
    }, {
      profile,
      loadHotel: (id) => getHotel(supabase, id),
      store: supabaseIntegrationStore(supabase),
      now: () => new Date(),
    });
    return json(res.body, res.status);
  }

  const match = path.match(/^\/hotels\/([0-9a-f-]{36})(?:\/(.*))?$/i);
  if (!match) return fail("Route inconnue", 404);
  const hotelId = match[1];
  const actionPath = match[2] ?? "";
  const hotel = await getHotel(supabase, hotelId);
  if (!hotel) return fail("Hôtel introuvable ou accès refusé", 404);

  if (req.method === "GET" && actionPath === "rates") {
    const range = dateRange(url);
    if (!range) return fail("Les paramètres from et to sont obligatoires (maximum 365 jours)");
    const { data, error, truncated } = await pagedQuery(() => supabase.from("daily_rate_intelligence")
      .select("*").eq("hotel_id", hotelId).gte("stay_date", range.from).lte("stay_date", range.to)
      .order("stay_date").order("id"), ENGINE_SOURCE_MAX_ROWS);
    if (truncated) return fail(truncatedReadMessage("Recommandations", ENGINE_SOURCE_MAX_ROWS), 413);
    if (error) return fail("Lecture des recommandations impossible", 400, error.message);
    return json({ ok: true, hotelId, ...range, data });
  }

  if (req.method === "GET" && actionPath === "events") {
    const range = dateRange(url);
    if (!range) return fail("Les paramètres from et to sont obligatoires (maximum 365 jours)");
    const { data, error } = await supabase.from("event_hotel_impacts")
      // Deux clés étrangères relient event_hotel_impacts à event_occurrences (simple et composite,
      // migration 20261113000400) : l'embed doit nommer la relation, sinon PostgREST refuse la requête.
      .select("*,events(id,title,category,status,official_url),event_occurrences!event_hotel_impacts_occurrence_id_fkey!inner(id,start_date,end_date,date_status)")
      .eq("hotel_id", hotelId).lte("event_occurrences.start_date", range.to)
      .gte("event_occurrences.end_date", range.from).order("final_rm_score", { ascending: false });
    if (error) return fail("Lecture des impacts événementiels impossible", 400, error.message);
    return json({ ok: true, hotelId, ...range, data });
  }

  if (req.method === "GET" && actionPath === "inventory-snapshots") {
    const range = dateRange(url);
    if (!range) return fail("Les paramètres from et to sont obligatoires (maximum 365 jours)");
    const { data, error, truncated } = await pagedQuery(() => supabase.from("hotel_inventory_snapshots")
      .select("*").eq("hotel_id", hotelId).gte("stay_date", range.from).lte("stay_date", range.to)
      .order("snapshot_at", { ascending: false }).order("id"), ENGINE_SOURCE_MAX_ROWS);
    if (truncated) return fail(truncatedReadMessage("Photos d'inventaire", ENGINE_SOURCE_MAX_ROWS), 413);
    if (error) return fail("Lecture des snapshots impossible", 400, error.message);
    return json({ ok: true, hotelId, ...range, data });
  }

  if (req.method === "GET" && actionPath === "backtests") {
    const { data, error } = await supabase.from("hotel_backtest_evaluations")
      .select("*").eq("hotel_id",hotelId).order("evaluated_at",{ascending:false}).limit(100);
    if (error) return fail("Lecture des évaluations de backtest impossible",400,error.message);
    return json({ok:true,hotelId,data});
  }

  if (req.method === "GET" && actionPath === "forecasts") {
    const range = dateRange(url);
    if (!range) return fail("Les paramètres from et to sont obligatoires (maximum 365 jours)");
    const { data, error, truncated } = await pagedQuery(() => supabase.from("daily_demand_forecasts")
      .select("*,revenue_forecast_runs!inner(model_name,model_version,as_of,run_status)")
      .eq("hotel_id", hotelId).gte("stay_date", range.from).lte("stay_date", range.to)
      .order("stay_date").order("id"), ENGINE_SOURCE_MAX_ROWS);
    if (truncated) return fail(truncatedReadMessage("Prévisions", ENGINE_SOURCE_MAX_ROWS), 413);
    if (error) return fail("Lecture des prévisions impossible", 400, error.message);
    return json({ ok: true, hotelId, ...range, data });
  }

  // Lectures GET : elles doivent précéder la garde POST ci-dessous (avant le 11/12/2026,
  // ces trois routes étaient placées après et répondaient toujours 404).
  if (req.method === "GET" && actionPath === "historical-import-v2-status") {
    return json({ ok: true, version: 2 });
  }

  if (req.method === "GET" && actionPath === "recommendations-v2-status") {
    return json({ ok: true, version: 2 });
  }

  if (req.method === "GET" && actionPath === "recommendations-v2") {
    const requestUrl = new URL(req.url);
    const start = requestUrl.searchParams.get("from");
    const end = requestUrl.searchParams.get("to");
    if (!start || !end || !isDate(start) || !isDate(end) || start > end || eachDate(start, end).length > 120) {
      return fail("Période de recommandations invalide (maximum 120 jours)");
    }
    const { data, error, truncated } = await pagedQuery(() => supabase.from("daily_rate_intelligence")
      .select("id,stay_date,room_type_id,rate_plan_id,engine_version,currency,current_bar,suggested_bar,delta_amount,delta_pct,demand_index,demand_level,occupancy_pct,rooms_remaining,pickup_24h,pickup_3d,pickup_7d,lighthouse_median,flowtym_compset_median,strategy_code,explanation,evidence,confidence_score,data_quality_status,recommendation_status,updated_at")
      .eq("hotel_id", hotelId)
      .gte("stay_date", start)
      .lte("stay_date", end)
      .order("stay_date", { ascending: true }).order("id"), ENGINE_SOURCE_MAX_ROWS);
    // Avant : .limit(5001) plafonné à 1 000 lignes par Supabase, avec truncated:false (6 typologies × 180 jours = 1 080 lignes).
    if (truncated) return fail(truncatedReadMessage("Recommandations", ENGINE_SOURCE_MAX_ROWS), 413);
    if (error) return fail("Lecture des recommandations Revenue impossible", 400, error.message);
    return json({ ok: true, truncated: false, data });
  }

  if (req.method === "GET" && actionPath === "performance-summary") {
    return await performanceSummary(supabase, hotel, url);
  }

  // Veille événementielle : propositions sourcées de l'hôtel (docs/EVENT_INTELLIGENCE.md).
  if (req.method === "GET" && actionPath === "events/suggestions") {
    const status = url.searchParams.get("status") ?? "pending";
    if (!["pending","approved","dismissed","all"].includes(status)) return fail("status : pending, approved, dismissed ou all");
    let query = supabase.from("event_suggestions")
      .select("id,proposed_event,source_url,review_status,review_reason,reviewed_at,published_occurrence_id,created_at")
      .eq("hotel_id",hotelId).order("created_at",{ascending:false}).limit(200);
    if (status !== "all") query = query.eq("review_status",status);
    const { data, error } = await query;
    if (error) return fail("Lecture des propositions d'événements impossible",400,error.message);
    return json({ ok: true, hotelId, canPublish: profile.role === "super_admin", data });
  }

  if (req.method !== "POST") return fail("Route inconnue", 404);
  if (!requireManager(profile)) return fail("Droits Revenue Manager ou administrateur requis", 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return fail("Corps JSON invalide"); }

  if (actionPath === "location") {
    const rawLat = body.lat;
    const rawLng = body.lng;
    const lat = rawLat === null ? null : numberOrNull(rawLat);
    const lng = rawLng === null ? null : numberOrNull(rawLng);
    if ((rawLat !== null && lat === null) || (rawLng !== null && lng === null)) return fail("Latitude ou longitude invalide");
    if ((lat === null) !== (lng === null)) return fail("Latitude et longitude doivent être renseignées ensemble");
    if (lat !== null && (lat < -90 || lat > 90)) return fail("Latitude hors limites");
    if (lng !== null && (lng < -180 || lng > 180)) return fail("Longitude hors limites");
    const { data, error } = await supabase.rpc("update_hotel_coordinates", {
      p_hotel_id: hotelId,
      p_lat: lat,
      p_lng: lng,
    });
    if (error) return fail("Coordonnées non enregistrées. Vérifiez que la migration hotel_coordinates_rpc est appliquée.", 409, error.message);
    return json({ ok: true, data });
  }

  if (actionPath === "decisions") {
    const { rateIntelligenceId, action, appliedRate, appliedMinStay, reasonCode, reasonText } = body;
    if (typeof rateIntelligenceId !== "string" || !["accept", "modify", "reject"].includes(String(action))) {
      return fail("rateIntelligenceId ou action invalide");
    }
    const { data, error } = await supabase.rpc("record_rm_decision", {
      p_hotel_id: hotelId,
      p_rate_intelligence_id: rateIntelligenceId,
      p_action: action,
      p_applied_rate: numberOrNull(appliedRate),
      p_applied_min_stay: typeof appliedMinStay === "number" && Number.isInteger(appliedMinStay) ? appliedMinStay : null,
      p_reason_code: typeof reasonCode === "string" ? reasonCode.slice(0, 80) : null,
      p_reason_text: typeof reasonText === "string" ? reasonText.slice(0, 2000) : null,
    });
    if (error) return fail("La décision n'a pas été enregistrée", 409, error.message);
    return json({ ok: true, data });
  }

  if (actionPath === "parameters") {
    const floor = numberOrNull(body.floorRate);
    const ceiling = numberOrNull(body.ceilingRate);
    const maxChange = numberOrNull(body.maxDailyRateChangePct);
    if (
      (floor !== null && floor <= 0) ||
      (ceiling !== null && ceiling <= 0) ||
      ((floor === null) !== (ceiling === null)) ||
      (floor !== null && ceiling !== null && ceiling < floor) ||
      (maxChange !== null && (maxChange <= 0 || maxChange > 100))
    ) {
      return fail("Le plancher et le plafond doivent être renseignés ensemble et cohérents ; la variation maximale, si renseignée, doit être comprise entre 0 et 100 %");
    }
    const profileRow = {
      organization_id: hotel.organization_id,
      hotel_id: hotelId,
      currency: typeof body.currency === "string" ? body.currency : hotel.currency,
      timezone: typeof body.timezone === "string" ? body.timezone : hotel.timezone,
      target_adr: numberOrNull(body.targetAdr),
      target_occupancy_pct: numberOrNull(body.targetOccupancyPct),
      target_revpar: numberOrNull(body.targetRevpar),
      floor_rate: floor,
      ceiling_rate: ceiling,
      max_daily_rate_change_pct: maxChange,
      distribution_cost_pct: numberOrNull(body.distributionCostPct),
      compset_config: Array.isArray(body.compsetConfig) ? body.compsetConfig : [],
      room_type_config: Array.isArray(body.roomTypeConfig) ? body.roomTypeConfig : [],
      demand_thresholds: typeof body.demandThresholds === "object" && body.demandThresholds !== null ? body.demandThresholds : {},
      updated_by: profile.id,
    };
    const { data, error } = await supabase.from("hotel_parameters_profiles")
      .upsert(profileRow, { onConflict: "hotel_id" }).select("*").single();
    if (error) return fail("Enregistrement des paramètres impossible", 400, error.message);
    return json({ ok: true, data });
  }

  if (actionPath === "inventory-snapshots") {
    if (!Array.isArray(body.snapshots) || body.snapshots.length < 1 || body.snapshots.length > 500) {
      return fail("Fournir entre 1 et 500 snapshots");
    }
    const rows = body.snapshots.map((s: any) => ({
      organization_id: hotel.organization_id, hotel_id: hotelId,
      room_type_id: typeof s.room_type_id === "string" ? s.room_type_id : null,
      stay_date: s.stay_date, snapshot_at: s.snapshot_at, source_system: String(s.source_system ?? "manual").slice(0,80),
      source_status: ["live","imported","fixture","simulation"].includes(s.source_status) ? s.source_status : "imported",
      total_rooms: numberOrNull(s.total_rooms), sellable_rooms: numberOrNull(s.sellable_rooms),
      rooms_sold: numberOrNull(s.rooms_sold), rooms_available: numberOrNull(s.rooms_available),
      out_of_order_rooms: numberOrNull(s.out_of_order_rooms), complimentary_rooms: numberOrNull(s.complimentary_rooms),
      occupancy_pct: numberOrNull(s.occupancy_pct), current_bar: numberOrNull(s.current_bar),
      currency: typeof s.currency === "string" ? s.currency : hotel.currency,
      min_stay: numberOrNull(s.min_stay), closed_to_arrival: typeof s.closed_to_arrival === "boolean" ? s.closed_to_arrival : null,
      closed_to_departure: typeof s.closed_to_departure === "boolean" ? s.closed_to_departure : null,
      raw_payload: s.raw_payload && typeof s.raw_payload === "object" ? s.raw_payload : {},
    }));
    if (rows.some((r: any) => !isDate(r.stay_date) || !r.snapshot_at || Number.isNaN(Date.parse(r.snapshot_at)))) {
      return fail("Chaque snapshot doit contenir stay_date et snapshot_at valides");
    }
    const { data, error } = await supabase.from("hotel_inventory_snapshots").insert(rows).select("id,stay_date,snapshot_at");
    if (error) return fail("Import des snapshots impossible", 400, error.message);
    return json({ ok: true, inserted: data?.length ?? 0, data }, 201);
  }

  if (actionPath === "price-experiments") {
    const experimentCode=body.experimentCode,experimentName=body.experimentName,assignmentUnit=body.assignmentUnit;
    const startDate=body.startDate,endDate=body.endDate;
    if (typeof experimentCode!=="string"||!experimentCode.trim()||typeof experimentName!=="string"||!experimentName.trim()||
        typeof assignmentUnit!=="string"||!["stay_date","room_type","rate_plan","channel","stay_date_room_type_rate_plan_channel"].includes(assignmentUnit)||
        !isDate(startDate)||!isDate(endDate)||endDate<startDate) return fail("Définition d'expérience invalide");
    const {data,error}=await supabase.from("hotel_price_experiments").insert({
      organization_id:hotel.organization_id,hotel_id:hotelId,experiment_code:experimentCode.trim(),
      experiment_name:experimentName.trim(),assignment_unit:assignmentUnit,start_date:startDate,end_date:endDate,
      hypothesis:typeof body.hypothesis==="string"?body.hypothesis:null,
      design:body.design&&typeof body.design==="object"?body.design:{},
      randomization_method:typeof body.randomizationMethod==="string"?body.randomizationMethod:null,
      randomization_verified:false,created_by:profile.id,
    }).select("*").single();
    if (error) return fail("Création de l'expérience tarifaire impossible",400,error.message);
    return json({ok:true,data,randomizationVerified:false},201);
  }

  if (actionPath === "price-experiment-observations") {
    if (!Array.isArray(body.observations)||body.observations.length<1||body.observations.length>2000) return fail("Fournir entre 1 et 2000 observations d'expérience");
    const rows=body.observations.map((o:any)=>({
      organization_id:hotel.organization_id,hotel_id:hotelId,experiment_id:o.experiment_id,
      group_type:o.group_type,stay_date:o.stay_date,room_type_id:o.room_type_id??null,rate_plan_id:o.rate_plan_id??null,
      channel:o.channel,currency:o.currency??hotel.currency,assigned_price:o.assigned_price,
      exposure_count:o.exposure_count,rooms_sold:o.rooms_sold,cancelled_rooms:o.cancelled_rooms??0,
      revenue_net:numberOrNull(o.revenue_net),source_status:o.source_status,source_name:o.source_name,
      observed_at:o.observed_at,evidence:o.evidence??{},
    }));
    for (const row of rows) {
      if (!isDate(row.stay_date)||!["control","treatment"].includes(row.group_type)||
          !Number.isFinite(Number(row.assigned_price))||Number(row.assigned_price)<=0||
          !Number.isInteger(row.exposure_count)||row.exposure_count<=0||
          !Number.isInteger(row.rooms_sold)||row.rooms_sold<0||
          !Number.isInteger(row.cancelled_rooms)||row.cancelled_rooms<0||
          !["live","imported","fixture","simulation"].includes(row.source_status)||
          typeof row.source_name!=="string"||!row.source_name||
          !row.observed_at||Number.isNaN(Date.parse(row.observed_at))) return fail("Observation d'expérience invalide");
    }
    const {data,error}=await supabase.from("hotel_price_experiment_observations").insert(rows).select("id,experiment_id,stay_date,group_type,source_status");
    if (error) return fail("Import des observations d'expérience impossible",400,error.message);
    return json({ok:true,inserted:data?.length??0,data},201);
  }

  if (actionPath === "demand-censoring-observations") {
    if (!Array.isArray(body.observations)||body.observations.length<1||body.observations.length>2000) return fail("Fournir entre 1 et 2000 observations de demande censurée");
    const rows=body.observations.map((o:any)=>({
      organization_id:hotel.organization_id,hotel_id:hotelId,stay_date:o.stay_date,
      room_type_id:o.room_type_id??null,rate_plan_id:o.rate_plan_id??null,channel:o.channel??null,currency:o.currency??hotel.currency,
      censoring_status:o.censoring_status,observed_at:o.observed_at,last_available_at:o.last_available_at??null,sold_out_at:o.sold_out_at??null,
      search_demand_count:numberOrNull(o.search_demand_count),booking_attempt_count:numberOrNull(o.booking_attempt_count),
      rejected_attempt_count:numberOrNull(o.rejected_attempt_count),estimated_lost_rooms:numberOrNull(o.estimated_lost_rooms),
      source_status:o.source_status,source_name:o.source_name,evidence:o.evidence??{},
    }));
    for (const row of rows) {
      if (!isDate(row.stay_date)||!["sold_out","capacity_constrained","unknown"].includes(row.censoring_status)||
          !row.observed_at||Number.isNaN(Date.parse(row.observed_at))||
          !["live","imported","fixture","simulation"].includes(row.source_status)||
          typeof row.source_name!=="string"||!row.source_name) return fail("Observation de demande censurée invalide");
    }
    const {data,error}=await supabase.from("hotel_demand_censoring_observations").insert(rows).select("id,stay_date,censoring_status,source_status");
    if (error) return fail("Import des observations de demande censurée impossible",400,error.message);
    return json({ok:true,inserted:data?.length??0,data},201);
  }

  if (actionPath === "price-experiments/review") {
    const experimentId=body.experimentId,action=body.action,reasonCode=body.reasonCode;
    if (typeof experimentId!=="string"||typeof action!=="string"||!["verify_randomization","complete"].includes(action)||
        typeof reasonCode!=="string"||!reasonCode.trim()) return fail("experimentId, action et reasonCode obligatoires");
    const evidence=body.evidence&&typeof body.evidence==="object"?body.evidence:null;
    if (action==="verify_randomization"&&!evidence) return fail("Les preuves de randomisation sont obligatoires");
    const {data,error}=await supabase.rpc("review_price_experiment",{
      p_hotel_id:hotelId,p_experiment_id:experimentId,p_action:action,p_reason_code:reasonCode.trim(),
      p_reason_text:typeof body.reasonText==="string"?body.reasonText:null,p_evidence:evidence,
    });
    if (error) return fail("Revue de l'expérience tarifaire impossible",409,error.message);
    return json({ok:true,data:Array.isArray(data)?data[0]:data,auditAppended:true},200);
  }

  if (actionPath === "elasticity/estimate") {
    const experimentId=body.experimentId;
    if (typeof experimentId!=="string") return fail("experimentId obligatoire");
    const {data:experiment,error:experimentError}=await supabase.from("hotel_price_experiments")
      .select("id,experiment_code,experiment_status,randomization_verified,start_date,end_date")
      .eq("id",experimentId).eq("hotel_id",hotelId).maybeSingle();
    if (experimentError||!experiment) return fail("Expérience tarifaire introuvable",404,experimentError?.message);
    if (experiment.experiment_status!=="completed"||!experiment.randomization_verified) {
      return fail("L'estimation exige une expérience terminée et une randomisation vérifiée par un responsable",409);
    }
    const {data:params,error:paramsError}=await supabase.from("hotel_parameters_profiles")
      .select("demand_thresholds").eq("hotel_id",hotelId).maybeSingle();
    if (paramsError) return fail("Lecture de la configuration d'élasticité impossible",400,paramsError.message);
    const cfg:any=params?.demand_thresholds?.elasticity_v1;
    const minPairs=Number(cfg?.min_pairs),minRSquared=Number(cfg?.min_r_squared),maxAbsElasticity=Number(cfg?.max_abs_elasticity);
    if (!Number.isInteger(minPairs)||minPairs<3||!Number.isFinite(minRSquared)||minRSquared<0||minRSquared>1||
        !Number.isFinite(maxAbsElasticity)||maxAbsElasticity<=0) return fail("elasticity_v1 doit définir min_pairs (>=3), min_r_squared (0–1) et max_abs_elasticity",422);
    const {data:observations,error:observationsError,truncated:observationsTruncated}=await pagedQuery(() => supabase.from("hotel_price_experiment_observations")
      .select("id,experiment_id,stay_date,room_type_id,rate_plan_id,channel,currency,group_type,assigned_price,exposure_count,rooms_sold,source_status")
      .eq("hotel_id",hotelId).eq("experiment_id",experimentId).in("source_status",["live","imported"]).order("id"), ENGINE_SOURCE_MAX_ROWS);
    if (observationsTruncated) return fail(truncatedReadMessage("Observations d'expérience", ENGINE_SOURCE_MAX_ROWS), 413);
    if (observationsError) return fail("Lecture des observations d'expérience impossible",400,observationsError.message);
    const estimate=estimatePairedPriceElasticity(observations??[],{minPairs,minRSquared,maxAbsElasticity});
    if (estimate.status!=="estimated") return json({ok:true,status:estimate.status,estimate,persisted:false,automaticActivation:false},200);
    const ruleKey=experiment.experiment_code;
    const {data:rule,error:ruleError}=await supabase.from("hotel_calibration_rules").insert({
      organization_id:hotel.organization_id,hotel_id:hotelId,rule_type:"price_elasticity",rule_key:ruleKey,rule_version:1,
      rule_value:estimate,source_method:"controlled_experiment",sample_count:estimate.samplePairs,
      r_squared:estimate.rSquared,confidence_level:95,rule_status:"pending_review",
      valid_from:experiment.start_date,valid_to:experiment.end_date,created_by:profile.id,
    }).select("*").single();
    if (ruleError) return fail("Persistance de la règle d'élasticité impossible",409,ruleError.message);
    return json({ok:true,status:"estimated",estimate,calibrationRule:rule,requiresHumanReview:true,automaticActivation:false},201);
  }

  if (actionPath === "calibration-rules") {
    const {data,error}=await supabase.from("hotel_calibration_rules").select("*")
      .eq("hotel_id",hotelId).order("created_at",{ascending:false}).limit(100);
    if (error) return fail("Lecture des règles de calibration impossible",400,error.message);
    return json({ok:true,data});
  }

  if (actionPath === "reservation-snapshots") {
    if (!Array.isArray(body.snapshots) || body.snapshots.length < 1 || body.snapshots.length > 500) {
      return fail("Fournir entre 1 et 500 snapshots de réservations");
    }
    const rows=body.snapshots.map((s:any)=>({
      organization_id:hotel.organization_id,hotel_id:hotelId,
      stay_date:s.stay_date,snapshot_at:s.snapshot_at,source_system:String(s.source_system??"manual").slice(0,80),
      source_status:["live","imported","fixture","simulation"].includes(s.source_status)?s.source_status:"imported",
      segment:typeof s.segment==="string"?s.segment:null,channel:typeof s.channel==="string"?s.channel:null,
      room_type_id:typeof s.room_type_id==="string"?s.room_type_id:null,
      rooms_otb:numberOrNull(s.rooms_otb),room_nights_otb:numberOrNull(s.room_nights_otb),
      booked_revenue:numberOrNull(s.booked_revenue),booked_adr:numberOrNull(s.booked_adr),
      cancellation_count:numberOrNull(s.cancellation_count),lead_time_days:numberOrNull(s.lead_time_days),
      currency:typeof s.currency==="string"?s.currency:hotel.currency,
      pickup_window_hours:numberOrNull(s.pickup_window_hours),period_start:s.period_start??null,
      new_rooms_booked:numberOrNull(s.new_rooms_booked),cancelled_rooms:numberOrNull(s.cancelled_rooms),
      moved_in_rooms:numberOrNull(s.moved_in_rooms)??0,moved_out_rooms:numberOrNull(s.moved_out_rooms)??0,
    }));
    for (let i=0;i<rows.length;i++) {
      const r:any=rows[i], source:any=body.snapshots[i];
      if (!isDate(r.stay_date) || !r.snapshot_at || Number.isNaN(Date.parse(r.snapshot_at))) return fail("stay_date/snapshot_at invalide");
      if (r.pickup_window_hours!==null) {
        if (![24,72,168].includes(r.pickup_window_hours) || !r.period_start ||
            !Number.isInteger(source.new_rooms_booked) || source.new_rooms_booked<0 ||
            !Number.isInteger(source.cancelled_rooms) || source.cancelled_rooms<0 ||
            (source.moved_in_rooms!==undefined && (!Number.isInteger(source.moved_in_rooms) || source.moved_in_rooms<0)) ||
            (source.moved_out_rooms!==undefined && (!Number.isInteger(source.moved_out_rooms) || source.moved_out_rooms<0))) {
          return fail("Un pickup exact exige une fenêtre 24/72/168h, period_start et des volumes entiers non négatifs de réservations, annulations et déplacements");
        }
        const hours=(Date.parse(r.snapshot_at)-Date.parse(r.period_start))/3600000;
        if (!Number.isFinite(hours) || Math.abs(hours-r.pickup_window_hours)>1) return fail("La période de pickup ne correspond pas à la fenêtre déclarée (tolérance ±1h)");
      }
    }
    const {data,error}=await supabase.from("hotel_reservation_snapshots").insert(rows).select("id,stay_date,snapshot_at,pickup_window_hours,net_pickup_rooms");
    if (error) return fail("Import des snapshots de réservations impossible",400,error.message);
    return json({ok:true,inserted:data?.length??0,data},201);
  }

  if (actionPath === "historical-import-v2") {
    if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 5000) {
      return fail("Fournir entre 1 et 5000 lignes historiques");
    }
    const snapshots = Array.isArray(body.snapshots) ? body.snapshots : [];
    if (snapshots.length > 10000) return fail("Maximum 10000 snapshots historiques par import");
    const sourceName = typeof body.sourceName === "string" && body.sourceName.trim() ? body.sourceName.trim().slice(0,120) : null;
    if (!sourceName) return fail("sourceName est obligatoire pour garantir la déduplication");
    const invalid = body.rows.filter((r: any) => {
      if (!isDate(r.stay_date)) return true;
      if (!Number.isInteger(r.day_of_week) || r.day_of_week < 0 || r.day_of_week > 6) return true;
      if (!Number.isInteger(r.week_of_year) || r.week_of_year < 1 || r.week_of_year > 53) return true;
      if (!Number.isInteger(r.month_of_year) || r.month_of_year < 1 || r.month_of_year > 12) return true;
      if (!Number.isInteger(r.year_of_stay) || r.year_of_stay < 2000 || r.year_of_stay > 2100) return true;
      if (!Number.isInteger(r.total_marketable_rooms) || r.total_marketable_rooms < 1) return true;
      if (!Number.isInteger(r.rooms_sold) || r.rooms_sold < 0) return true;
      for (const field of ["available_rooms", "complimentary_rooms", "out_of_order_rooms", "reservations_count", "guests_count"]) {
        if (r[field] != null && (!Number.isInteger(r[field]) || r[field] < 0)) return true;
      }
      const occupancy = numberOrNull(r.occupancy_pct);
      if (occupancy === null || occupancy < 0 || occupancy > 100) return true;
      for (const field of ["adr_net", "revpar", "accommodation_revenue", "net_adr"]) {
        if (r[field] != null && (!Number.isFinite(Number(r[field])) || Number(r[field]) < 0)) return true;
      }
      return false;
    });
    if (invalid.length) {
      return fail("Une ou plusieurs lignes historiques contiennent des dates, capacités ou indicateurs invalides", 422, { invalidRows: invalid.length });
    }

    const invalidSnapshots = snapshots.filter((s: any) => {
      if (!isDate(s.observation_date) || !isDate(s.arrival_date)) return true;
      const expectedDays = Math.round((Date.parse(s.arrival_date + "T00:00:00Z") - Date.parse(s.observation_date + "T00:00:00Z")) / 86400000);
      return !Number.isInteger(s.days_before_arrival) || s.days_before_arrival < 0 ||
        s.days_before_arrival !== expectedDays ||
        !Number.isInteger(s.rooms_booked_otb) || s.rooms_booked_otb < 0 ||
        !Number.isInteger(s.rooms_available) || s.rooms_available < 0 ||
        numberOrNull(s.projected_occupancy_pct) === null || Number(s.projected_occupancy_pct) < 0 || Number(s.projected_occupancy_pct) > 100 ||
        (s.booked_adr != null && (!Number.isFinite(Number(s.booked_adr)) || Number(s.booked_adr) < 0)) ||
        (s.booked_revenue != null && (!Number.isFinite(Number(s.booked_revenue)) || Number(s.booked_revenue) < 0)) ||
        (s.rooms_booked_otb > 0 && s.booked_adr == null && s.booked_revenue == null) ||
        (s.pickup_since_previous != null && !Number.isInteger(s.pickup_since_previous)) ||
        (s.cancellations_since_previous != null && (!Number.isInteger(s.cancellations_since_previous) || s.cancellations_since_previous < 0));
    });
    if (invalidSnapshots.length) {
      return fail("Un ou plusieurs snapshots sont invalides : dates, lead time ou métriques OTB incohérentes", 422, { invalidSnapshots: invalidSnapshots.length });
    }

    const dates = body.rows.map((r: any) => r.stay_date).sort();
    const { data: log, error: logError } = await supabase.from("hotel_historical_import_logs").insert({
      organization_id: hotel.organization_id, hotel_id: hotelId,
      file_name: typeof body.fileName === "string" ? body.fileName.slice(0,255) : "historical-import",
      file_size_bytes: Number.isFinite(Number(body.fileSizeBytes)) && Number(body.fileSizeBytes) > 0 ? Math.round(Number(body.fileSizeBytes)) : null,
      records_count: body.rows.length, rejected_count: 0, date_start: dates[0], date_end: dates[dates.length-1],
      import_status: "pending", warnings: [], errors: [], detected_columns: Array.isArray(body.detectedColumns) ? body.detectedColumns : [],
      imported_by: profile.id,
    }).select("id").single();
    if (logError || !log) return fail("Création du journal d'import impossible", 400, logError?.message);

    const rows = body.rows.map((r: any) => ({
      ...r, id: undefined, organization_id: hotel.organization_id, hotel_id: hotelId,
      source_name: sourceName, source_status: "imported", import_batch_id: log.id,
      raw_record: r.raw_record && typeof r.raw_record === "object" ? r.raw_record : r,
      currency: hotel.currency,
    }));
    const { data, error } = await supabase.from("hotel_historical_daily")
      .upsert(rows, { onConflict: "hotel_id,stay_date,source_name" }).select("id");
    if (error) {
      await supabase.from("hotel_historical_import_logs").update({
        import_status: "failed", rejected_count: body.rows.length, errors: [{ phase: "daily", message: error.message }],
      }).eq("id", log.id);
      return fail("Import historique quotidien échoué", 400, error.message);
    }

    let snapshotsImported = 0;
    if (snapshots.length > 0) {
      const snapshotRows = snapshots.map((s: any) => ({
        organization_id: hotel.organization_id, hotel_id: hotelId,
        observation_date: s.observation_date, arrival_date: s.arrival_date,
        days_before_arrival: s.days_before_arrival, rooms_booked_otb: s.rooms_booked_otb,
        rooms_available: s.rooms_available, projected_occupancy_pct: s.projected_occupancy_pct,
        booked_adr: s.booked_adr, booked_revenue: s.booked_revenue,
        pickup_since_previous: s.pickup_since_previous,
        cancellations_since_previous: s.cancellations_since_previous,
        public_rate: numberOrNull(s.public_rate), compset_rate: numberOrNull(s.compset_rate),
        source_status: "imported", source_name: sourceName, import_batch_id: log.id,
      }));
      const { data: snapshotData, error: snapshotError } = await supabase.from("hotel_historical_demand_snapshots")
        .upsert(snapshotRows, { onConflict: "hotel_id,observation_date,arrival_date,source_name" }).select("id");
      if (snapshotError) {
        await supabase.from("hotel_historical_import_logs").update({
          import_status: "failed",
          records_count: data?.length ?? 0,
          errors: [{ phase: "snapshots", message: snapshotError.message }],
        }).eq("id", log.id);
        return fail("Historique quotidien enregistré, mais import des snapshots OTB échoué", 400, {
          importId: log.id, dailyImported: data?.length ?? 0, snapshotError: snapshotError.message,
        });
      }
      snapshotsImported = snapshotData?.length ?? 0;
    }

    await supabase.from("hotel_historical_import_logs").update({
      import_status: "completed", records_count: data?.length ?? 0,
      warnings: snapshots.length === 0 ? [{ message: "Aucun snapshot OTB fourni dans le fichier." }] : [],
    }).eq("id", log.id);
    return json({ ok: true, importId: log.id, imported: data?.length ?? 0, snapshotsImported }, 201);
  }

  if (actionPath === "forecasts/baseline") {
    const start=body.startDate,end=body.endDate;
    if (!isDate(start)||!isDate(end)||start>end||eachDate(start,end).length>180) return fail("startDate/endDate invalides (maximum 180 jours)");
    const asOf=new Date();
    const today=new Intl.DateTimeFormat("en-CA",{timeZone:hotel.timezone,year:"numeric",month:"2-digit",day:"2-digit"}).format(asOf);
    if (start<today) return fail("Une prévision opérationnelle doit porter sur aujourd'hui ou une date future. Utilisez le backtest walk-forward pour le passé.",422);
    const cutoff=addDays(today,-1095);
    // Avant : .limit(5000)/.limit(10000) plafonnés à 1 000 lignes par Supabase : 3 ans d'historique
    // (1 095 nuits) perdaient leurs plus anciennes nuits sans le dire.
    const [historyResult,demandResult]=await Promise.all([
      pagedQuery(() => supabase.from("hotel_historical_daily").select("id,stay_date,day_of_week,occupancy_pct,adr_net,revpar,source_status,updated_at")
        .eq("hotel_id",hotelId).gte("stay_date",cutoff).lt("stay_date",today).in("source_status",["real","imported"])
        .order("updated_at",{ascending:false}).order("id"), HISTORY_MAX_ROWS),
      pagedQuery(() => supabase.from("hotel_historical_demand_snapshots").select("id,arrival_date,observation_date,days_before_arrival,source_status")
        .eq("hotel_id",hotelId).gte("arrival_date",cutoff).lt("arrival_date",today).in("source_status",["real","imported"])
        .order("observation_date",{ascending:false}).order("id"), IMPORTED_SOURCE_MAX_ROWS),
    ]);
    if (historyResult.truncated||demandResult.truncated) return fail(truncatedReadMessage(historyResult.truncated?"Historique journalier":"Historique de demande",historyResult.truncated?HISTORY_MAX_ROWS:IMPORTED_SOURCE_MAX_ROWS),413);
    if (historyResult.error||demandResult.error) return fail("Lecture de l'historique Revenue impossible",400,historyResult.error?.message??demandResult.error?.message);
    const history=historyResult.data??[],demandHistory=demandResult.data??[];
    const otbContext=await loadForecastOnTheBooks(supabase,hotel,start,end,asOf.toISOString());
    if (otbContext.error) return fail("Lecture du carnet (OTB) impossible",400,otbContext.error);
    const actualByDate=new Map<string,any>();
    for (const row of history) if (!actualByDate.has(row.stay_date)&&numberOrNull(row.occupancy_pct)!==null) actualByDate.set(row.stay_date,row);
    const models=[
      {name:"seasonal_naive_same_month_weekday",version:"1.0.0",minimumSamples:3},
      {name:"same_weekday_last_year",version:"1.0.0",minimumSamples:1},
      {name:"seasonal_average_same_month",version:"1.0.0",minimumSamples:3},
      {name:"pickup_historical_comparable",version:"1.0.0",minimumSamples:3},
    ];
    const modelResults:any[]=[];
    for (const model of models) {
      const {data:run,error:runError}=await supabase.from("revenue_forecast_runs").insert({
        organization_id:hotel.organization_id,hotel_id:hotelId,model_name:model.name,model_version:model.version,
        as_of:asOf.toISOString(),horizon_start:start,horizon_end:end,
        input_freshness:{historicalDailyRows:history.length,historicalDemandSnapshots:demandHistory.length,cutoff,asOf:asOf.toISOString()},
        parameters:{minimumSamples:model.minimumSamples,lookbackDays:1095,timezone:hotel.timezone},
        run_status:"running",created_by:profile.id,
      }).select("id").single();
      if (runError||!run) return fail("Création du run de prévision impossible",400,runError?.message);
      const forecasts:any[]=[];
      for (const stayDate of eachDate(start,end)) {
        const leadDays=Math.max(0,Math.round((Date.parse(stayDate+"T00:00:00Z")-Date.parse(today+"T00:00:00Z"))/86400000));
        const sampleRows=selectForecastTrainingRows(model.name as any,stayDate,today,leadDays,history as any,demandHistory as any,actualByDate);
        const baseline=summarizeForecastSamples(sampleRows as any,model.minimumSamples);
        if (!baseline) continue;
        // Une prévision ne descend jamais sous le carnet déjà confirmé (plancher OTB).
        const otb=otbContext.byDate.get(stayDate)??null;
        const summary=applyOnTheBooksFloor(baseline,otb?.roomsOtb??null,otbContext.capacityFor(stayDate));
        const floor=summary.onTheBooksFloor;
        // RevPAR médian historique incohérent avec une occupation relevée : recalculé si l'ADR est connu, sinon inconnu.
        const revpar=floor.applied ? (summary.adrP50!==null ? Math.round(summary.adrP50*summary.occupancyP50)/100 : null) : summary.revparP50;
        forecasts.push({
          organization_id:hotel.organization_id,hotel_id:hotelId,forecast_run_id:run.id,stay_date:stayDate,
          occupancy_p10:summary.occupancyP10,occupancy_p50:summary.occupancyP50,occupancy_p90:summary.occupancyP90,
          adr_p50:summary.adrP50,revpar_p50:revpar,confidence_score:null,
          drivers:[
            {type:model.name,sampleCount:summary.sampleCount,leadDays,lookbackDays:1095,sourceStatus:["real","imported"],baselineOccupancyP50:baseline.occupancyP50},
            {type:"on_the_books_floor",applied:floor.applied,reason:floor.reason,otbOccupancyPct:floor.otbOccupancyPct,
              roomsOtb:otb?.roomsOtb??null,otbSnapshotAt:otb?.snapshotAt??null,otbSourceSystem:otb?.sourceSystem??null,
              capacity:otbContext.capacityFor(stayDate),otbOrigin:otbContext.origin},
          ],
          source_status:"derived",
        });
      }
      let insertError:any=null;
      if (forecasts.length) insertError=(await supabase.from("daily_demand_forecasts").insert(forecasts)).error;
      await supabase.from("revenue_forecast_runs").update({run_status:insertError?"failed":"completed",error_message:insertError?.message??null}).eq("id",run.id);
      if (insertError) return fail("Persistance des prévisions impossible",400,insertError.message);
      modelResults.push({modelName:model.name,modelVersion:model.version,forecastRunId:run.id,datesRequested:eachDate(start,end).length,
        datesForecast:forecasts.length,skippedForInsufficientHistory:eachDate(start,end).length-forecasts.length});
    }
    return json({ok:true,hotelId,asOf:asOf.toISOString(),models:modelResults,forecastingIsBaselineOnly:true,
      onTheBooksFloor:{datesWithOtb:otbContext.byDate.size,origin:otbContext.origin,capacitySource:otbContext.capacitySource}},201);
  }

  if (actionPath === "events/suggestions") {
    const nowIso = new Date().toISOString();
    const checked = validateEventSuggestion(body, nowIso);
    if (!checked.ok) return json({ ok: false, error: "Proposition refusée : preuves ou champs invalides", details: checked.errors }, 422);
    const proposal = { ...checked.value, normalized_title: normalizeEventTitle(checked.value.title), submitted_by: profile.id, submitted_at: nowIso };
    const { data: duplicate } = await supabase.from("event_suggestions").select("id")
      .eq("hotel_id",hotelId).eq("review_status","pending")
      .eq("proposed_event->>normalized_title",proposal.normalized_title).eq("proposed_event->>start_date",proposal.start_date).maybeSingle();
    if (duplicate) return fail("Une proposition identique (titre et date de début) attend déjà la publication",409,duplicate.id);
    const { data, error } = await supabase.from("event_suggestions").insert({
      organization_id: hotel.organization_id, hotel_id: hotelId, proposed_event: proposal,
      source_url: proposal.evidence[0].source_url, confidence_score: null, review_status: "pending",
    }).select("id,review_status,created_at").single();
    if (error) return fail("Enregistrement de la proposition impossible",400,error.message);
    return json({ ok: true, data, nextStep: "Publication au catalogue par un super-administrateur, puis score d'impact et validation humaine" },201);
  }

  if (actionPath === "events/suggestions/publish") {
    if (typeof body.suggestionId !== "string") return fail("suggestionId obligatoire");
    const { data: suggestion } = await supabase.from("event_suggestions").select("id").eq("id",body.suggestionId).eq("hotel_id",hotelId).maybeSingle();
    if (!suggestion) return fail("Proposition introuvable pour cet hôtel",404);
    const { data, error } = await supabase.rpc("publish_event_suggestion",{ p_suggestion_id: body.suggestionId });
    if (error) return fail("Publication impossible",error.code === "42501" ? 403 : 409,error.message);
    const row = Array.isArray(data) ? data[0] : data;
    return json({ ok: true, data: row, nextStep: "Calculer le score d'impact (events/score) puis valider" },201);
  }

  if (actionPath === "events/suggestions/dismiss") {
    if (typeof body.suggestionId !== "string" || typeof body.reason !== "string" || !body.reason.trim()) return fail("suggestionId et reason obligatoires");
    const { data, error } = await supabase.from("event_suggestions")
      .update({ review_status: "dismissed", reviewed_by: profile.id, reviewed_at: new Date().toISOString(), review_reason: body.reason.trim().slice(0,500) })
      .eq("id",body.suggestionId).eq("hotel_id",hotelId).eq("review_status","pending").select("id,review_status").maybeSingle();
    if (error) return fail("Rejet impossible",400,error.message);
    if (!data) return fail("Proposition introuvable ou déjà traitée",404);
    return json({ ok: true, data, reason: body.reason.trim() });
  }

  if (actionPath === "events/decisions") {
    const occurrenceId=body.occurrenceId,action=body.action,reasonCode=body.reasonCode,reasonText=body.reasonText;
    if (typeof occurrenceId!=="string" || typeof action!=="string" || !["validate","dismiss"].includes(action) || typeof reasonCode!=="string" || !reasonCode.trim()) {
      return fail("occurrenceId, action validate/dismiss et reasonCode sont obligatoires");
    }
    const {data:impact,error:impactError}=await supabase.from("event_hotel_impacts")
      .select("id,impact_status").eq("hotel_id",hotelId).eq("occurrence_id",occurrenceId).maybeSingle();
    if (impactError||!impact) return fail("Impact événementiel introuvable",404,impactError?.message);
    const {data,error}=await supabase.rpc("record_event_impact_decision",{
      p_hotel_id:hotelId,p_impact_id:impact.id,p_action:action,p_reason_code:reasonCode.trim(),p_reason_text:typeof reasonText==="string"?reasonText:null,
    });
    if (error) return fail("Décision événementielle impossible",409,error.message);
    return json({ok:true,data:Array.isArray(data)?data[0]:data,auditAppended:true},200);
  }

  if (actionPath === "events/score") {
    const occurrenceId = body.occurrenceId;
    if (typeof occurrenceId !== "string") return fail("occurrenceId obligatoire");
    if (hotel.lat === null || hotel.lng === null) return fail("Latitude/longitude de l'hôtel manquante : aucun score de proximité ne sera inventé",422);
    const [{data:params,error:paramsError},{data:occurrence,error:occurrenceError}] = await Promise.all([
      supabase.from("hotel_parameters_profiles").select("demand_thresholds").eq("hotel_id",hotelId).maybeSingle(),
      supabase.from("event_occurrences").select("id,event_id,start_date,end_date,date_status,attendance_estimate,events(id,title,category,status,expected_attendance,international_ratio_pct,recurrence_frequency,official_url,venues(id,name,latitude,longitude,capacity,verification_status),event_evidence(source_name,source_url,trust_score,verified_at))").eq("id",occurrenceId).maybeSingle(),
    ]);
    if (paramsError || occurrenceError) return fail("Lecture des paramètres ou de l'événement impossible",400,paramsError?.message ?? occurrenceError?.message);
    if (!occurrence) return fail("Occurrence événementielle introuvable",404);
    const event:any = occurrence.events;
    const venue:any = event?.venues;
    if (!event || !["confirmed","probable","estimated_recurrent"].includes(event.status) || occurrence.date_status !== "confirmed") return fail("Seuls les événements confirmés ou probables avec dates confirmées sont scorables",422);
    if (venue?.verification_status !== "verified" || numberOrNull(venue?.latitude)===null || numberOrNull(venue?.longitude)===null) {
      return fail("Lieu non vérifié ou coordonnées manquantes : score de proximité indisponible",422);
    }
    const cfg:any = params?.demand_thresholds?.event_impact_v1;
    if (!cfg?.weights || !cfg?.scales || !cfg?.recurrence_scores) {
      return fail("Le modèle event_impact_v1 doit être configuré par hôtel avant le calcul",422);
    }
    const weights=cfg.weights as Record<string,number>;
    const keys=["attendance","international","duration","proximity","capacity","notoriety","recurrence","extra_nights","segment_fit","historical_demand"];
    const totalWeight=keys.reduce((sum,k)=>sum+(Number(weights[k])||0),0);
    const scales=cfg.scales as Record<string,number>;
    if (totalWeight<=0 || keys.some(k=>!Number.isFinite(Number(weights[k])) || Number(weights[k])<0) ||
        !Number.isFinite(Number(scales.attendance)) || Number(scales.attendance)<=0 ||
        !Number.isFinite(Number(scales.duration_days)) || Number(scales.duration_days)<=0 ||
        !Number.isFinite(Number(scales.max_distance_km)) || Number(scales.max_distance_km)<=0 ||
        !Number.isFinite(Number(scales.venue_capacity)) || Number(scales.venue_capacity)<=0 ||
        !Number.isFinite(Number(cfg.minimum_weight_coverage_pct)) || Number(cfg.minimum_weight_coverage_pct)<=0 ||
        !Number.isInteger(Number(cfg.minimum_components)) || Number(cfg.minimum_components)<1) {
      return fail("Configuration event_impact_v1 invalide : weights, scales et seuils obligatoires",422);
    }
    const distance=calculateHaversineKm(Number(hotel.lat),Number(hotel.lng),Number(venue.latitude),Number(venue.longitude));
    const durationDays=Math.max(1,Math.round((Date.parse(occurrence.end_date+"T00:00:00Z")-Date.parse(occurrence.start_date+"T00:00:00Z"))/86400000)+1);
    const attendance=numberOrNull(occurrence.attendance_estimate) ?? numberOrNull(event.expected_attendance);
    const evidence=(event.event_evidence??[]).filter((e:any)=>e.verified_at && numberOrNull(e.trust_score)!==null);
    // Fiabilité moyenne des preuves (barème par type de source). Ce n'est PAS la notoriété de l'événement :
    // avant le 11/12/2026 elle alimentait la composante « notoriété », ce qui comptait deux fois les preuves.
    const sourceTrust=evidence.length ? evidence.reduce((sum:number,e:any)=>sum+Number(e.trust_score),0)/evidence.length : null;
    const notoriety:number|null=null;
    const recurrence=event.recurrence_frequency ? numberOrNull(cfg.recurrence_scores[event.recurrence_frequency]) : null;
    const segmentFit=hotel.segment && cfg.segment_fit_by_category
      ? numberOrNull(cfg.segment_fit_by_category[hotel.segment]?.[event.category]) : null;
    const historyStart=addDays(occurrence.start_date,-1095);
    const historyEnd=addDays(occurrence.end_date,-365);
    const {data:historicalRows,error:historicalError,truncated:historicalTruncated}=await pagedQuery(() => supabase.from("hotel_historical_daily")
      .select("id,stay_date,day_of_week,occupancy_pct,source_status")
      .eq("hotel_id",hotelId).gte("stay_date",historyStart).lte("stay_date",historyEnd)
      .in("source_status",["real","imported"]).order("stay_date").order("id"), HISTORY_MAX_ROWS);
    if (historicalTruncated) return fail(truncatedReadMessage("Historique hôtelier pour l'événement",HISTORY_MAX_ROWS),413);
    if (historicalError) return fail("Lecture de l'historique hôtelier pour l'événement impossible",400,historicalError.message);
    const historicalOccupancies:number[]=[];
    for (const eventDay of eachDate(occurrence.start_date,occurrence.end_date)) {
      const eventDow=new Date(eventDay+"T00:00:00Z").getUTCDay();
      for (const yearOffset of [365,730,1095]) {
        const comparableDate=addDays(eventDay,-yearOffset);
        const lower=addDays(comparableDate,-7),upper=addDays(comparableDate,7);
        const candidates=(historicalRows??[]).filter((r:any)=>
          r.stay_date>=lower&&r.stay_date<=upper&&
          (r.day_of_week??new Date(r.stay_date+"T00:00:00Z").getUTCDay())===eventDow&&
          numberOrNull(r.occupancy_pct)!==null
        ).sort((a:any,b:any)=>Math.abs(Date.parse(a.stay_date)-Date.parse(comparableDate+"T00:00:00Z"))-
          Math.abs(Date.parse(b.stay_date)-Date.parse(comparableDate+"T00:00:00Z")));
        if (candidates.length) historicalOccupancies.push(Number(candidates[0].occupancy_pct));
      }
    }
    const historicalDemand=median(historicalOccupancies);
    const components:Record<string,number|null>={
      attendance:attendance===null?null:clamp(attendance/Number(scales.attendance)*100,0,100),
      international:numberOrNull(event.international_ratio_pct),
      duration:clamp(durationDays/Number(scales.duration_days)*100,0,100),
      proximity:clamp(100*(1-distance/Number(scales.max_distance_km)),0,100),
      capacity:numberOrNull(venue.capacity)===null?null:clamp(Number(venue.capacity)/Number(scales.venue_capacity)*100,0,100),
      notoriety:notoriety,
      recurrence:recurrence,
      extra_nights:null,
      segment_fit:segmentFit,
      historical_demand:historicalDemand,
    };
    const available=keys.filter(k=>components[k]!==null && Number(weights[k])>0);
    const coveredWeight=available.reduce((sum,k)=>sum+Number(weights[k]),0);
    const coverage=Math.round(100*coveredWeight/totalWeight);
    const componentCount=available.length;
    const score=componentCount>=Number(cfg.minimum_components) && coverage>=Number(cfg.minimum_weight_coverage_pct)
      ? Math.round(available.reduce((sum,k)=>sum+Number(weights[k])*Number(components[k]),0)/coveredWeight)
      : null;
    const scoreComponents={...components,weights,coveredWeight,totalWeight,componentCount,coverageScore:coverage,historicalDemandMethod:"same_weekday_within_7_days_in_prior_1_to_3_years",historicalDemandSampleCount:historicalOccupancies.length,extraNightsStatus:"not_computed_no_verified_historical_lift_model",notorietyStatus:"not_measured_no_independent_source",sourceTrustAvg:sourceTrust===null?null:Math.round(sourceTrust),distanceKm:Math.round(distance*100)/100};
    const sourceEvidence=[...evidence.map((e:any)=>({sourceName:e.source_name,sourceUrl:e.source_url,trustScore:e.trust_score,verifiedAt:e.verified_at})),{type:"hotel_historical_demand",sampleCount:historicalOccupancies.length,method:"same weekday within ±7 days in prior 1–3 years",sourceStatus:"real_or_imported"}];
    const {data:existing,error:existingError}=await supabase.from("event_hotel_impacts")
      .select("id,impact_status").eq("hotel_id",hotelId).eq("occurrence_id",occurrenceId).maybeSingle();
    if (existingError) return fail("Vérification de l'impact existant impossible",400,existingError.message);
    if (existing && existing.impact_status!=="to_review") return fail("Impact déjà validé ou écarté : révision explicite requise avant recalcul",409);
    const impactRow={
      organization_id:hotel.organization_id,hotel_id:hotelId,event_id:occurrence.event_id,occurrence_id:occurrenceId,
      distance_km:Math.round(distance*100)/100,drive_time_minutes:null,transit_time_minutes:null,
      attendance_score:components.attendance,international_score:components.international,
      duration_score:components.duration,proximity_score:components.proximity,
      recurrence_score:components.recurrence,capacity_score:components.capacity,
      notoriety_score:components.notoriety,extra_nights_score:null,segment_fit_score:components.segment_fit,
      historical_demand_score:components.historical_demand,historical_demand_sample_count:historicalOccupancies.length,
      source_confidence_score:sourceTrust===null?null:Math.round(sourceTrust),score_components:scoreComponents,source_evidence:sourceEvidence,
      final_rm_score:score,confidence_score:coverage,estimated_demand_lift_pct:null,estimated_adr_lift_pct:null,
      recommended_action:score===null?"À compléter — preuves ou composants insuffisants":"À valider par le Revenue Manager",
      impact_status:"to_review",calculated_at:new Date().toISOString(),
    };
    const result=existing
      ? await supabase.from("event_hotel_impacts").update(impactRow).eq("id",existing.id).select("*").single()
      : await supabase.from("event_hotel_impacts").insert(impactRow).select("*").single();
    if (result.error) return fail("Enregistrement de l'impact hôtel impossible",400,result.error.message);
    return json({ok:true,data:result.data,requiresHumanValidation:true,driveTimeCalculated:false,extraNightsCalculated:false},201);
  }

  if (actionPath === "backtests/walk-forward") {
    const start=body.startDate,end=body.endDate;
    const horizonDays=Number(body.horizonDays),minimumSamples=Number(body.minimumSamples??3);
    const today=new Intl.DateTimeFormat("en-CA",{timeZone:hotel.timezone,year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    if (!isDate(start)||!isDate(end)||start>end||end>=today||eachDate(start,end).length>90) return fail("La période de backtest doit être historique, valide et limitée à 90 jours",422);
    if (!Number.isInteger(horizonDays)||horizonDays<1||horizonDays>365||!Number.isInteger(minimumSamples)||minimumSamples<1||minimumSamples>30) return fail("horizonDays (1–365) et minimumSamples (1–30) invalides",422);
    const cutoff=addDays(start,-1095-horizonDays);
    const [historyResult,demandResult]=await Promise.all([
      pagedQuery(() => supabase.from("hotel_historical_daily").select("id,stay_date,day_of_week,occupancy_pct,adr_net,revpar,source_status,updated_at")
        .eq("hotel_id",hotelId).gte("stay_date",cutoff).lte("stay_date",end).in("source_status",["real","imported"])
        .order("updated_at",{ascending:false}).order("id"), HISTORY_MAX_ROWS),
      pagedQuery(() => supabase.from("hotel_historical_demand_snapshots").select("id,arrival_date,observation_date,days_before_arrival,source_status")
        .eq("hotel_id",hotelId).gte("arrival_date",cutoff).lte("arrival_date",end).in("source_status",["real","imported"])
        .order("observation_date",{ascending:false}).order("id"), IMPORTED_SOURCE_MAX_ROWS),
    ]);
    if (historyResult.truncated||demandResult.truncated) return fail(truncatedReadMessage(historyResult.truncated?"Historique journalier":"Historique de demande",historyResult.truncated?HISTORY_MAX_ROWS:IMPORTED_SOURCE_MAX_ROWS),413);
    if (historyResult.error||demandResult.error) return fail("Lecture des historiques walk-forward impossible",400,historyResult.error?.message??demandResult.error?.message);
    const history=historyResult.data??[],demandSnapshots=demandResult.data??[];
    const actualByDate=new Map<string,any>();
    for (const row of history) if (!actualByDate.has(row.stay_date)&&numberOrNull(row.occupancy_pct)!==null) actualByDate.set(row.stay_date,row);
    const modelNames=["seasonal_naive_same_month_weekday","same_weekday_last_year","seasonal_average_same_month","pickup_historical_comparable"];
    const results:Record<string,{actual:number[];forecast:number[];p10:number[];p90:number[];covered:number}>={};
    for (const name of modelNames) results[name]={actual:[],forecast:[],p10:[],p90:[],covered:0};
    for (const stayDate of eachDate(start,end)) {
      const actualRow=actualByDate.get(stayDate);
      if (!actualRow) continue;
      const actual=Number(actualRow.occupancy_pct),asOfDate=addDays(stayDate,-horizonDays);
      for (const name of modelNames) {
        const sampleRows=selectForecastTrainingRows(name as any,stayDate,asOfDate,horizonDays,history as any,demandSnapshots as any,actualByDate);
        const summary=summarizeForecastSamples(sampleRows as any,minimumSamples);
        if (!summary) continue;
        const result=results[name];
        result.actual.push(actual);result.forecast.push(summary.occupancyP50);
        if (summary.occupancyP10!==null&&summary.occupancyP90!==null) {
          result.p10.push(summary.occupancyP10);result.p90.push(summary.occupancyP90);
          if (actual>=summary.occupancyP10&&actual<=summary.occupancyP90) result.covered++;
        }
      }
    }
    const modelMetrics:Record<string,any>={};
    for (const name of modelNames) modelMetrics[name]=calculateForecastMetrics(results[name].actual,results[name].forecast);
    const persisted:any[]=[];
    for (const name of modelNames) {
      const r=results[name],metrics=modelMetrics[name];
      if (!metrics) continue;
      const intervalCount=r.p10.length,coverage=intervalCount?r.covered/intervalCount:null;
      const {data:row,error}=await supabase.from("hotel_backtest_evaluations").insert({
        organization_id:hotel.organization_id,hotel_id:hotelId,model_name:name,model_version:"1.0.0",
        evaluated_from:start,evaluated_to:end,horizon_days:horizonDays,sample_count:metrics.sampleCount,
        wape:metrics.wape,mae:metrics.mae,rmse:metrics.rmse,bias_pct:metrics.biasPct,
        baseline_metrics:modelMetrics,metrics_by_horizon:{[String(horizonDays)]:metrics},
        calibration:{occupancyP10P90Coverage:coverage,intervalSampleCount:intervalCount},
        leakage_checks:{rollingOrigin:true,trainingRowsStrictlyBeforeEachAsOf:true,demandSnapshotsObservedOnOrBeforeEachAsOf:true,sourceStatuses:["real","imported"],minimumSamples},
        created_by:profile.id,
      }).select("*").single();
      if (error) return fail("Persistance du backtest walk-forward impossible",400,error.message);
      persisted.push(row);
    }
    if (!persisted.length) return fail("Aucun modèle n'a atteint le nombre minimal d'échantillons sur la période",422);
    return json({ok:true,hotelId,horizonDays,rollingOrigin:true,models:persisted,comparison:modelMetrics},201);
  }

  if (actionPath === "backtests/evaluate") {
    const forecastRunId = body.forecastRunId;
    if (typeof forecastRunId !== "string") return fail("forecastRunId obligatoire");
    const { data: run, error: runError } = await supabase.from("revenue_forecast_runs")
      .select("id,model_name,model_version,as_of,horizon_start,horizon_end,run_status")
      .eq("id",forecastRunId).eq("hotel_id",hotelId).maybeSingle();
    if (runError || !run) return fail("Run de prévision introuvable pour cet hôtel",404,runError?.message);
    if (run.run_status !== "completed") return fail("Seuls les runs terminés peuvent être évalués",409);
    const [{data:forecastRows,error:forecastError},{data:actualRows,error:actualError}] = await Promise.all([
      supabase.from("daily_demand_forecasts").select("stay_date,occupancy_p10,occupancy_p50,occupancy_p90")
        .eq("forecast_run_id",forecastRunId).eq("hotel_id",hotelId).is("room_type_id",null).order("stay_date"),
      supabase.from("hotel_historical_daily").select("stay_date,occupancy_pct,source_status,updated_at")
        .eq("hotel_id",hotelId).in("source_status",["real","imported"])
        .gte("stay_date",run.horizon_start).lte("stay_date",run.horizon_end).order("updated_at",{ascending:false}),
    ]);
    if (forecastError || actualError) return fail("Lecture des données de backtest impossible",400,forecastError?.message ?? actualError?.message);
    const actualByDate = new Map<string,number>();
    for (const row of actualRows ?? []) {
      if (!actualByDate.has(row.stay_date) && numberOrNull(row.occupancy_pct)!==null) actualByDate.set(row.stay_date,Number(row.occupancy_pct));
    }
    const pairedRows = (forecastRows ?? []).filter((row:any) =>
      Date.parse(run.as_of) < Date.parse(row.stay_date+"T00:00:00Z") && actualByDate.has(row.stay_date) && numberOrNull(row.occupancy_p50)!==null
    );
    if (!pairedRows.length) return fail("Aucune paire prévision/réel éligible. Les dates doivent être postérieures au as_of du run et disposer d'un réel historique.",422);
    const actual = pairedRows.map((row:any)=>actualByDate.get(row.stay_date)!);
    const forecast = pairedRows.map((row:any)=>Number(row.occupancy_p50));
    const metrics = calculateForecastMetrics(actual,forecast)!;
    const intervalRows = pairedRows.filter((row:any)=>numberOrNull(row.occupancy_p10)!==null && numberOrNull(row.occupancy_p90)!==null);
    const intervalCoverage = intervalRows.length
      ? intervalRows.filter((row:any)=>actualByDate.get(row.stay_date)!>=Number(row.occupancy_p10) && actualByDate.get(row.stay_date)!<=Number(row.occupancy_p90)).length/intervalRows.length
      : null;
    const firstDate = pairedRows[0].stay_date;
    const lastDate = pairedRows[pairedRows.length-1].stay_date;
    const horizonDays = Math.round((Date.parse(lastDate+"T00:00:00Z")-Date.parse(run.as_of))/86400000);
    const {data:evaluation,error:evaluationError}=await supabase.from("hotel_backtest_evaluations").insert({
      organization_id:hotel.organization_id,hotel_id:hotelId,model_name:run.model_name,model_version:run.model_version,
      evaluated_from:firstDate,evaluated_to:lastDate,horizon_days:horizonDays,sample_count:metrics.sampleCount,
      wape:metrics.wape,mae:metrics.mae,rmse:metrics.rmse,bias_pct:metrics.biasPct,
      baseline_metrics:{model:run.model_name,modelVersion:run.model_version},
      metrics_by_horizon:{overall:metrics},
      calibration:{occupancyP10P90Coverage:intervalCoverage,intervalSampleCount:intervalRows.length},
      leakage_checks:{runAsOfBeforeStayDate:true,onlyRealOrImportedActuals:true,excludedForecastDates:(forecastRows??[]).length-pairedRows.length},
      created_by:profile.id,
    }).select("*").single();
    if (evaluationError) return fail("Enregistrement du backtest impossible",400,evaluationError.message);
    return json({ok:true,data:evaluation},201);
  }

  if (actionPath === "recommendations-v2-generate") {
    const start = body.startDate, end = body.endDate;
    if (!isDate(start) || !isDate(end) || start > end || eachDate(start,end).length > 90) {
      return fail("startDate/endDate invalides (maximum 90 jours)");
    }
    const [{ data: params }, { data: hotelSettings }] = await Promise.all([
      supabase.from("hotel_parameters_profiles").select("*").eq("hotel_id",hotelId).maybeSingle(),
      supabase.from("hotels").select("rate_floor,rate_ceiling,max_rate_change_pct,room_count").eq("id",hotelId).single(),
    ]);
    if (!params) {
      return fail("Le modèle pricing_v1 doit être configuré dans les paramètres de l'hôtel avant de générer des recommandations", 422);
    }
    const parsed = parsePricingConfig(params?.demand_thresholds?.pricing_v1 ?? null, {
      floor: numberOrNull(params.floor_rate) ?? numberOrNull(hotelSettings?.rate_floor),
      ceiling: numberOrNull(params.ceiling_rate) ?? numberOrNull(hotelSettings?.rate_ceiling),
      maxChangePct: numberOrNull(params.max_daily_rate_change_pct) ?? numberOrNull(hotelSettings?.max_rate_change_pct),
    });
    if (!parsed.ok) return fail(parsed.error, 422);
    const config = parsed.config;
    // Instant de calcul unique pour toute la génération : rend le lot cohérent et rejouable.
    const asOf = new Date().toISOString();

    const [{ data: ratePlan, error: ratePlanError }, { data: roomTypes, error: roomTypesError }] = await Promise.all([
      supabase.from("hotel_rate_plans").select("id,code,name,currency,is_active,is_public")
        .eq("hotel_id",hotelId).eq("code",config.baseRatePlanCode).eq("is_active",true).eq("is_public",true).maybeSingle(),
      supabase.from("hotel_room_types").select("id,code,name,rooms_count")
        .eq("hotel_id",hotelId).eq("is_active",true).order("name"),
    ]);
    if (ratePlanError || roomTypesError) return fail("Lecture des référentiels chambre et tarif impossible",400,ratePlanError?.message ?? roomTypesError?.message);
    if (!ratePlan) return fail("Le plan BAR sélectionné n'existe pas, n'est pas actif ou n'est pas déclaré public",422);
    if (!roomTypes?.length) return fail("Aucune typologie active n'est configurée pour cet hôtel",422);

    // Photos de carnet nécessaires au pickup J-7 : 7 jours + tolérance de fraîcheur.
    const oldestSnapshot = new Date(Date.parse(asOf) - (7 * 24 + config.maxPickupSnapshotAgeHours) * 3600000).toISOString();
    const compset = config.compset, marketDemand = config.marketDemand;
    const compRatesPromise = compset
      ? pagedQuery(() => supabase.from("lighthouse_rate_observations")
          .select("id,stay_date,competitor_id,rate_amount,availability_status,observed_at,source_status")
          .eq("hotel_id",hotelId).eq("availability_status","available")
          .eq("los",compset.los).eq("pos",compset.pos).eq("currency",hotel.currency)
          .eq("room_type",compset.roomType).eq("rate_plan",compset.ratePlan).eq("channel",compset.channel)
          .not("competitor_id","is",null).in("source_status",["live","imported"])
          .gte("stay_date",start).lte("stay_date",end).not("rate_amount","is",null)
          .order("observed_at",{ascending:false}).order("id"), ENGINE_SOURCE_MAX_ROWS)
      : Promise.resolve({data:[],error:null});
    const marketDemandPromise = marketDemand
      ? pagedQuery(() => supabase.from("lighthouse_market_observations")
          .select("id,stay_date,observed_at,source_channel,los_nights,guests_count,market_median_rate,demand_index,demand_index_raw,demand_index_scale,demand_evolution_1d,demand_evolution_3d,demand_evolution_7d,hotel_lowest_rate,hotel_availability_status,compset_average,compset_min,compset_max,market_rank,market_rank_total,total_available_hotels,total_sold_out_hotels,source_status,source_hash")
          .eq("hotel_id",hotelId).eq("source_channel",marketDemand.sourceChannel)
          .eq("los_nights",marketDemand.los).eq("guests_count",marketDemand.guests)
          .in("source_status",["live","imported"]).gte("stay_date",start).lte("stay_date",end)
          .order("observed_at",{ascending:false}).order("id"), ENGINE_SOURCE_MAX_ROWS)
      : Promise.resolve({data:[],error:null});

    const [rateObservationResult,inventoryResult,reservationResult,compRateResult,marketResult,impactResult,decisionResult] = await Promise.all([
      pagedQuery(() => supabase.from("hotel_rate_plan_observations")
        .select("id,room_type_id,stay_date,snapshot_at,rate_amount,availability_status,source_status")
        .eq("hotel_id",hotelId).eq("rate_plan_id",ratePlan.id)
        .eq("availability_status","available").in("source_status",["live","imported"])
        .not("rate_amount","is",null).gte("stay_date",start).lte("stay_date",end)
        .order("snapshot_at",{ascending:false}).order("id"), ENGINE_SOURCE_MAX_ROWS),
      pagedQuery(() => supabase.from("hotel_inventory_snapshots")
        .select("id,room_type_id,stay_date,snapshot_at,rooms_available,source_status")
        .eq("hotel_id",hotelId).in("source_status",["live","imported"])
        .gte("stay_date",start).lte("stay_date",end).order("snapshot_at",{ascending:false}).order("id"), ENGINE_SOURCE_MAX_ROWS),
      pagedQuery(() => supabase.from("hotel_reservation_snapshots")
        .select("id,room_type_id,stay_date,snapshot_at,source_status,source_system,segment,channel,rooms_otb,booked_revenue,pickup_window_hours,net_pickup_rooms,new_rooms_booked,cancelled_rooms,lead_time_days,booked_adr,cancellation_count")
        .eq("hotel_id",hotelId).in("source_status",["live","imported"])
        .or("pickup_window_hours.is.null,pickup_window_hours.in.(24,72,168)")
        .gte("snapshot_at",oldestSnapshot)
        .gte("stay_date",start).lte("stay_date",end)
        .order("snapshot_at",{ascending:false}).order("id"), ENGINE_SOURCE_MAX_ROWS),
      compRatesPromise,
      marketDemandPromise,
      pagedQuery(() => supabase.from("event_hotel_impacts")
        .select("id,final_rm_score,confidence_score,distance_km,reviewed_at,occurrence_id,event_id,source_evidence,events(title,category,status),event_occurrences!event_hotel_impacts_occurrence_id_fkey(start_date,end_date,date_status)")
        .eq("hotel_id",hotelId).eq("impact_status","validated")
        // Événement qui chevauche la période (pas seulement contenu dedans).
        .lte("event_occurrences.start_date",end).gte("event_occurrences.end_date",start)
        .not("final_rm_score","is",null).order("id"), ENGINE_SOURCE_MAX_ROWS),
      pagedQuery(() => supabase.from("daily_rate_intelligence")
        .select("id,room_type_id,stay_date,decision_at,recommendation_status")
        .eq("hotel_id",hotelId).eq("rate_plan_id",ratePlan.id).neq("recommendation_status","pending")
        .not("decision_at","is",null).gte("stay_date",start).lte("stay_date",end)
        .order("decision_at",{ascending:false}).order("id"), ENGINE_SOURCE_MAX_ROWS),
    ]);
    const queryError = rateObservationResult.error ?? inventoryResult.error ?? reservationResult.error ??
      compRateResult.error ?? marketResult.error ?? impactResult.error ?? decisionResult.error;
    if (queryError) return fail("Lecture des données sources Revenue impossible",400,queryError.message);
    const truncatedSources = Object.entries({
      rates: rateObservationResult, inventory: inventoryResult, reservations: reservationResult,
      competitors: compRateResult, market: marketResult, event_impacts: impactResult, decisions: decisionResult,
    } as Record<string, { truncated?: boolean }>).filter(([, r]) => r.truncated).map(([name]) => name);
    if (truncatedSources.length) {
      // Une lecture tronquée ferait disparaître les observations les plus anciennes sans le dire.
      return fail(`Volume de données sources trop important pour la période (plus de ${ENGINE_SOURCE_MAX_ROWS.toLocaleString("fr-FR")} lignes) : calcul refusé plutôt que fait sur une partie des données. Réduire l'intervalle de dates`, 413, truncatedSources.join(","));
    }

    const eventImpacts = (impactResult.data ?? []).flatMap((row:any) => {
      const occurrence = row.event_occurrences;
      const sources = Array.isArray(row.source_evidence) ? row.source_evidence.filter((e:any)=>typeof e?.sourceUrl==="string") : [];
      return occurrence?.start_date && occurrence?.end_date
        ? [{ final_rm_score: row.final_rm_score, start_date: occurrence.start_date, end_date: occurrence.end_date,
            occurrence_id: row.occurrence_id, event_id: row.event_id, title: row.events?.title ?? null, category: row.events?.category ?? null,
            event_status: row.events?.status ?? null, date_status: occurrence.date_status ?? null, reviewed_at: row.reviewed_at ?? null,
            confidence_score: row.confidence_score, distance_km: row.distance_km, source_count: sources.length }]
        : [];
    });
    // Fraîcheur de la veille : dernière décision humaine (validation ou rejet) sur un impact de l'hôtel.
    const {data:lastWatchReview} = await supabase.from("event_hotel_impacts").select("reviewed_at")
      .eq("hotel_id",hotelId).not("reviewed_at","is",null).lte("reviewed_at",asOf)
      .order("reviewed_at",{ascending:false}).limit(1).maybeSingle();

    // Données importées ou saisies (migration 20261211170000) : réservations détaillées,
    // tarifs concurrents et demande marché. Chaque apport est tracé dans la preuve.
    const configuredReference = typeof params.demand_thresholds?.pricing_v1?.reservation_reference_source_system === "string"
      ? params.demand_thresholds.pricing_v1.reservation_reference_source_system : null;
    const [eventsLoad, manualCompResult, manualMarketResult] = await Promise.all([
      loadReservationWindow(supabase, hotelId, { startDate: start, endDate: end, asOf, sinceIso: oldestSnapshot }),
      config.compset
        ? pagedQuery(() => supabase.from("hotel_competitor_rate_observations")
            .select("id,competitor_id,competitor_name,stay_date,observed_at,source_system,rate_amount,availability_status,room_type_label,rate_plan_label,los_nights,guests_count,channel,currency")
            .eq("hotel_id",hotelId).gte("stay_date",start).lte("stay_date",end).lte("observed_at",asOf)
            .order("observed_at",{ascending:false}).order("id"), IMPORTED_SOURCE_MAX_ROWS)
        : Promise.resolve({data:[],error:null}),
      config.marketDemand
        ? pagedQuery(() => supabase.from("hotel_market_demand_observations")
            .select("id,stay_date,observed_at,source_system,demand_index,demand_level,market_occupancy_pct")
            .eq("hotel_id",hotelId).gte("stay_date",start).lte("stay_date",end).lte("observed_at",asOf)
            .order("observed_at",{ascending:false}).order("id"), IMPORTED_SOURCE_MAX_ROWS)
        : Promise.resolve({data:[],error:null}),
    ]);
    const importedError = eventsLoad.error ??
      (isMissingRelation(manualCompResult.error) ? null : manualCompResult.error) ??
      (isMissingRelation(manualMarketResult.error) ? null : manualMarketResult.error);
    if (importedError) return fail("Lecture des données importées impossible",400,importedError.message);
    const importedTruncated = [
      eventsLoad.status === "truncated" ? "reservation_events" : null,
      (manualCompResult as any).truncated ? "imported_competitor_rates" : null,
      (manualMarketResult as any).truncated ? "imported_market_demand" : null,
    ].filter(Boolean);
    if (importedTruncated.length) {
      return fail(eventsLoad.error?.message ?? `Volume de données importées trop important pour la période (plus de ${IMPORTED_SOURCE_MAX_ROWS.toLocaleString("fr-FR")} lignes) : calcul refusé plutôt que fait sur une partie des données. Réduire l'intervalle de dates`, 413, importedTruncated.join(","));
    }
    const reservationReport = buildReservationSourceReport(eventsLoad.window.events, asOf, configuredReference, eventsLoad.window.sourceStats);
    const derived = reservationReport.referenceSource
      ? deriveReservationSnapshots(eventsLoad.window.events, {
          asOf, referenceSource: reservationReport.referenceSource, dates: eachDate(start,end),
          roomTypeIds: (roomTypes as any[]).map((rt) => rt.id), hotelCurrency: hotel.currency, sinceIso: oldestSnapshot,
          exports: eventsLoad.window.exports,
        })
      : null;
    const reservationSelection = selectReservationSnapshotOrigin((reservationResult.data ?? []) as any[], (derived?.rows ?? []) as any[]);
    // Carnet attendu (v3.5) : garde-fou contre les réservations qui ne viendront pas. Lecture
    // indépendante : en échec, le moteur tourne sans garde-fou et le dit dans la preuve.
    const expectedSummary = config.hardening.expectedOtbGuard
      ? await expectedOnTheBooksFor(supabase, hotelId, asOf, { from: start, to: end }, reservationReport.referenceSource)
      : null;
    const expectedOtb = expectedSummary && expectedSummary.status === "available" && expectedSummary.result
      ? {
          sourceSystem: expectedSummary.sourceSystem, perimeter: expectedSummary.perimeter,
          method: expectedSummary.result.method, nights: expectedSummary.result.nights, warnings: expectedSummary.result.warnings,
        }
      : null;
    const manualComp = config.compset
      ? selectComparableCompetitorRates((manualCompResult.data ?? []) as any[], config.compset, hotel.currency)
      : null;
    const manualMarket = selectMarketDemandObservations((manualMarketResult.data ?? []) as any[]);
    const provenance = {
      importedTables: isMissingRelation(manualCompResult.error) || eventsLoad.status === "table_absent_migration_not_applied"
        ? "absent_migration_20261211170000_not_applied" : "available",
      reservations: {
        referenceSource: reservationReport.referenceSource,
        referenceStatus: reservationReport.referenceStatus,
        sources: reservationReport.sources,
        partialMatched: reservationReport.partialMatched,
        partialUnmatchedNotCounted: reservationReport.partialUnmatched,
        unmappedRoomTypeReservations: reservationReport.unmappedRoomTypeReservations,
        exportsUsed: derived?.exportsUsed ?? [],
        read: { mode: eventsLoad.mode, ...eventsLoad.window.counts },
        datesWithUnmappedRoomType: derived?.datesWithUnmappedRoomType ?? [],
        cellsFromReservations: reservationSelection.cellsFromReservations,
        cellsFromImportedSnapshots: reservationSelection.cellsFromImportedSnapshots,
      },
      importedCompetitorRates: manualComp
        ? { used: manualComp.rows.length, unspecifiedDimensions: manualComp.unspecifiedDimensions, excluded: manualComp.excluded }
        : null,
      importedMarketDemand: config.marketDemand ? { used: manualMarket.rows.length, withoutIndexIgnored: manualMarket.withoutIndex } : null,
      expectedOnTheBooks: expectedSummary
        ? { status: expectedSummary.status, sourceSystem: expectedSummary.sourceSystem, perimeter: expectedSummary.perimeter,
            reason: (expectedSummary as { reason?: string }).reason ?? null, warnings: expectedSummary.result?.warnings ?? [] }
        : { status: "disabled_by_config" },
    };

    const cells = generateRoomTypeRecommendations({
      asOf,
      dates: eachDate(start,end),
      currency: hotel.currency,
      hotelRoomCount: numberOrNull(hotelSettings?.room_count),
      roomTypes: roomTypes as any,
      ratePlan: ratePlan as any,
      rateObservations: (rateObservationResult.data ?? []) as any,
      inventorySnapshots: (inventoryResult.data ?? []) as any,
      reservationSnapshots: reservationSelection.rows as any,
      competitorRates: [...(compRateResult.data ?? []), ...(manualComp?.rows ?? [])] as any,
      marketObservations: [...(marketResult.data ?? []), ...(config.marketDemand ? manualMarket.rows : [])] as any,
      eventImpacts,
      eventWatchReviewedAt: lastWatchReview?.reviewed_at ?? null,
      calendar: { country: normalizeCountry(hotel.country), schoolZone: schoolZoneForCity(hotel.city) },
      decisions: (decisionResult.data ?? []) as any,
      allowedSourceStatuses: ["live","imported"],
      provenance,
      timeZone: hotel.timezone ?? null,
      expectedOtb,
    }, config);

    const output:any[] = [];
    let skipped = 0;
    for (const cell of cells) {
      if (cell.status === "skipped") {
        output.push({stayDate:cell.stayDate,roomTypeCode:cell.roomType.code,status:"skipped",reason:cell.reason});
        skipped++;
        continue;
      }
      const { decision } = cell;
      const evidence = { ...cell.evidence, pricingConfig: params.demand_thresholds.pricing_v1 };
      const {data:persisted,error:persistError} = await supabase.rpc("persist_rm_recommendation_v2",{
        p_organization_id:hotel.organization_id,
        p_hotel_id:hotelId,
        p_room_type_id:cell.roomType.id,
        p_rate_plan_id:ratePlan.id,
        p_stay_date:cell.stayDate,
        p_currency:hotel.currency,
        p_current_bar:cell.currentBar,
        p_suggested_bar:decision.suggestedBar,
        p_delta_amount:decision.deltaAmount,
        p_delta_pct:decision.deltaPct,
        p_demand_index:decision.demandIndex,
        p_demand_level:decision.demandLevel,
        p_occupancy_pct:cell.occupancyPct,
        p_rooms_remaining:cell.roomsRemaining,
        p_pickup_24h:cell.pickups["24h"],
        p_pickup_3d:cell.pickups["3d"],
        p_pickup_7d:cell.pickups["7d"],
        p_lighthouse_median:cell.marketMedian,
        p_flowtym_compset_median:cell.compsetMedian,
        p_strategy_code:decision.strategyCode,
        p_explanation:cell.explanation,
        p_evidence:evidence,
        p_confidence_score:decision.confidenceScore,
        p_data_quality_status:decision.dataQualityStatus,
        p_input_snapshot:evidence,
        p_engine_version:ENGINE_VERSION,
      });
      if (persistError) {
        // 55000 : la cellule a déjà été décidée pour cette version du moteur (avant la
        // migration 20261211150000). On le signale pour cette cellule sans interrompre le lot.
        if (persistError.code === "55000") {
          output.push({stayDate:cell.stayDate,roomTypeCode:cell.roomType.code,status:"skipped",reason:"already_decided_for_engine_version"});
          skipped++;
          continue;
        }
        return fail("Persistance idempotente de la recommandation par typologie impossible",409,persistError.message);
      }
      const saved = Array.isArray(persisted) ? persisted[0] : persisted;
      output.push({
        recommendationId:saved?.id,
        stayDate:cell.stayDate,
        leadDays:cell.leadDays,
        roomTypeCode:cell.roomType.code,
        roomTypeName:cell.roomType.name,
        ratePlanCode:ratePlan.code,
        currentBar:cell.currentBar,
        suggestedBar:decision.suggestedBar,
        deltaAmount:decision.deltaAmount,
        deltaPct:decision.deltaPct,
        demandIndex:decision.demandIndex,
        bucket:decision.demandLevel,
        occupancyPct:cell.occupancyPct,
        roomsRemaining:cell.roomsRemaining,
        pickup24h:cell.pickups["24h"],
        pickup3d:cell.pickups["3d"],
        pickup7d:cell.pickups["7d"],
        marketMedian:cell.marketMedian,
        compsetMedian:cell.compsetMedian,
        coverageScore:decision.confidenceScore,
        reasons:cell.reasons,
        status:decision.dataQualityStatus,
        action:decision.sufficient ? "REVIEW_RECOMMENDATION" : "HOLD",
      });
    }
    return json({
      ok:true,
      hotelId,
      asOf,
      engineVersion:ENGINE_VERSION,
      baseRatePlanCode:ratePlan.code,
      // generated = recommandations réellement enregistrées ; les cellules ignorées sont comptées à part.
      generated:output.length - skipped,
      cells:output.length,
      skipped,
      requiresHumanApproval:true,
      automaticPublication:false,
      dataProvenance:provenance,
      data:output,
    },201);
  }

  return fail("Route inconnue", 404);
}

Deno.serve(withSupabase({ auth: "user" }, async (req, ctx) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const userId = ctx.userClaims?.id;
    if (!userId) return fail("Authentification requise", 401);
    return await handle(req, ctx.supabase, userId);
  } catch (error) {
    console.error("[revenue-api]", error);
    return fail("Erreur interne du service Revenue Management", 500);
  }
}));
