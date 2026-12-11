/**
 * Accès Supabase du planning tarifaire, de la configuration des plans et de l'inventaire manuel.
 *
 * - Lectures : client Supabase de l'utilisateur connecté, filtrées par RLS (can_access_hotel).
 * - Écritures : uniquement via les RPC save_rate_plan_rule, save_rate_calendar_entries et
 *   save_inventory_overrides (droits admin / revenue manager, contrôle de version, audit).
 * - Aucun repli localStorage, aucun envoi vers un PMS ou un channel manager.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  CalendarEntry, InventoryOverride, InventorySnapshot, RateObservation, RatePlanRow, Recommendation, RoomTypeRow,
} from "../domain/ratePlanningGrid";
import type { CalculationMode, PlanNature, RatePlanRule, RoundingRule } from "../domain/tariffRules";

export const RATE_PLANNING_MIGRATION = "20261211120000_rate_planning_configuration_inventory";

export class PlanningSchemaMissingError extends Error {
  constructor(detail: string) {
    super(
      `Le schéma du planning tarifaire n'est pas installé sur ce projet Supabase (migration ${RATE_PLANNING_MIGRATION}). ` +
      `Aucune donnée n'est enregistrée localement à la place. Détail : ${detail}`,
    );
    this.name = "PlanningSchemaMissingError";
  }
}

const ERROR_MESSAGES: Record<string, string> = {
  AUTH_REQUIRED: "Session expirée : reconnectez-vous.",
  HOTEL_NOT_FOUND: "Hôtel introuvable ou inaccessible.",
  HOTEL_SCOPE_FORBIDDEN: "Droits Revenue Manager ou administrateur requis pour modifier cet hôtel.",
  RATE_PLAN_NOT_FOUND: "Plan tarifaire introuvable pour cet hôtel.",
  ROOM_TYPE_NOT_FOUND: "Typologie introuvable pour cet hôtel.",
  REFERENCE_PLAN_INVALID: "Le plan de référence doit être un plan actif de cet hôtel.",
  RATE_PLAN_CYCLE: "Cette relation créerait une dépendance circulaire entre plans.",
  VERSION_CONFLICT: "Ces données ont été modifiées entre-temps par un autre utilisateur. Rechargez puis recommencez.",
  RATE_BELOW_PLAN_FLOOR: "Tarif inférieur au plancher configuré pour ce plan.",
  RATE_ABOVE_PLAN_CEILING: "Tarif supérieur au plafond configuré pour ce plan.",
  OUT_OF_ORDER_EXCEEDS_PHYSICAL: "Plus de chambres hors service que de chambres physiques.",
  SELLABLE_EXCEEDS_PHYSICAL: "Vendables + hors service dépasse le parc physique de la typologie.",
  ENTRIES_REQUIRED: "Aucune modification à enregistrer.",
  TOO_MANY_ENTRIES: "Lot trop volumineux (3 000 cellules maximum). Réduisez la période.",
};

function translate(error: { message?: string; code?: string; details?: string | null } | null): Error {
  const raw = error?.message ?? "Erreur inconnue";
  const code = error?.code ?? "";
  // 42P01 : relation absente ; PGRST202 / PGRST205 : fonction ou table absente du cache PostgREST.
  if (code === "42P01" || code === "PGRST202" || code === "PGRST205" || code === "42883" || /does not exist|Could not find the (function|table)/i.test(raw)) {
    return new PlanningSchemaMissingError(raw);
  }
  const known = Object.keys(ERROR_MESSAGES).find((k) => raw.includes(k));
  return new Error(known ? ERROR_MESSAGES[known] : raw);
}

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * PostgREST plafonne chaque réponse (1 000 lignes par défaut sur Supabase) : sans pagination,
 * la grille serait tronquée en silence. On pagine jusqu'à épuisement, avec un garde-fou.
 */
const PAGE = 1000;
const MAX_ROWS = 50000;
async function fetchAll(build: () => any): Promise<{ data: any[]; error: any }> {
  const out: any[] = [];
  // On avance du nombre de lignes réellement reçues : si le serveur plafonne plus bas que PAGE
  // (réglage max_rows), on continue quand même jusqu'à une page vide.
  while (out.length < MAX_ROWS) {
    const { data, error } = await build().range(out.length, out.length + PAGE - 1);
    if (error) return { data: out, error };
    if (!data || data.length === 0) return { data: out, error: null };
    out.push(...data);
  }
  return { data: out, error: { message: `Plus de ${MAX_ROWS} lignes sur la période : réduisez l'horizon affiché.` } };
}

export interface PlanningData {
  roomTypes: RoomTypeRow[];
  ratePlans: RatePlanRow[];
  rules: Map<string, StoredRule>;
  entries: CalendarEntry[];
  observations: RateObservation[];
  recommendations: Recommendation[];
  snapshots: InventorySnapshot[];
  overrides: InventoryOverride[];
}

export interface StoredRule extends RatePlanRule {
  id: string | null;
  version: number | null;
  breakfastIncluded: boolean;
  cancellationPolicy: string | null;
  minStayDefault: number | null;
  updatedAt: string | null;
}

export async function loadStructure(supabase: SupabaseClient, hotelId: string) {
  const [rooms, plans, rules] = await Promise.all([
    supabase.from("hotel_room_types").select("id,code,name,rooms_count,is_active").eq("hotel_id", hotelId).order("code"),
    supabase.from("hotel_rate_plans").select("id,code,name,room_type_id,is_active,refundable,meal_plan").eq("hotel_id", hotelId).order("code"),
    supabase.from("hotel_rate_plan_rules").select("*").eq("hotel_id", hotelId),
  ]);
  if (rooms.error) throw translate(rooms.error);
  if (plans.error) throw translate(plans.error);
  if (rules.error) throw translate(rules.error);

  const roomTypes: RoomTypeRow[] = (rooms.data ?? []).map((r: any) => ({
    id: r.id, code: r.code, name: r.name, roomsCount: num(r.rooms_count), isActive: r.is_active !== false,
  }));
  const ratePlans: RatePlanRow[] = (plans.data ?? []).map((p: any) => ({
    id: p.id, code: p.code, name: p.name, roomTypeId: p.room_type_id ?? null, isActive: p.is_active !== false,
    refundable: p.refundable ?? null, mealPlan: p.meal_plan ?? null,
  }));
  const byPlan = new Map((rules.data ?? []).map((r: any) => [r.rate_plan_id as string, r]));
  const ruleMap = new Map<string, StoredRule>();
  for (const p of ratePlans) {
    const r: any = byPlan.get(p.id);
    ruleMap.set(p.id, {
      id: r?.id ?? null,
      version: r?.version ?? null,
      ratePlanId: p.id,
      code: p.code,
      name: p.name,
      isActive: p.isActive,
      planNature: (r?.plan_nature as PlanNature) ?? "independent",
      referenceRatePlanId: r?.reference_rate_plan_id ?? null,
      calculationMode: (r?.calculation_mode as CalculationMode) ?? null,
      variationValue: num(r?.variation_value),
      roundingRule: (r?.rounding_rule as RoundingRule) ?? "none",
      floorAmount: num(r?.floor_amount),
      ceilingAmount: num(r?.ceiling_amount),
      relationActive: r?.relation_active ?? true,
      breakfastIncluded: r?.breakfast_included ?? false,
      cancellationPolicy: r?.cancellation_policy ?? null,
      minStayDefault: num(r?.min_stay_default),
      updatedAt: r?.updated_at ?? null,
    });
  }
  return { roomTypes, ratePlans, rules: ruleMap };
}

export async function loadPlanningWindow(supabase: SupabaseClient, hotelId: string, from: string, to: string): Promise<PlanningData> {
  const structure = await loadStructure(supabase, hotelId);
  const [entries, observations, recos, snapshots, overrides] = await Promise.all([
    fetchAll(() => supabase.from("hotel_rate_calendar_entries")
      .select("id,room_type_id,rate_plan_id,stay_date,rate_amount,min_stay,max_stay,closed_to_arrival,closed_to_departure,stop_sell,origin,version,updated_at")
      .eq("hotel_id", hotelId).gte("stay_date", from).lte("stay_date", to).order("id")),
    fetchAll(() => supabase.from("hotel_rate_plan_observations")
      .select("room_type_id,rate_plan_id,stay_date,rate_amount,availability_status,snapshot_at,source_system")
      .eq("hotel_id", hotelId).gte("stay_date", from).lte("stay_date", to).order("id")),
    fetchAll(() => supabase.from("daily_rate_intelligence")
      .select("id,room_type_id,rate_plan_id,stay_date,suggested_bar,current_bar,confidence_score,data_quality_status,explanation,recommendation_status")
      .eq("hotel_id", hotelId).eq("recommendation_status", "pending").gte("stay_date", from).lte("stay_date", to).order("id")),
    fetchAll(() => supabase.from("hotel_inventory_snapshots")
      .select("room_type_id,stay_date,snapshot_at,source_system,total_rooms,sellable_rooms,rooms_sold,rooms_available,out_of_order_rooms")
      .eq("hotel_id", hotelId).gte("stay_date", from).lte("stay_date", to).order("id")),
    fetchAll(() => supabase.from("hotel_inventory_overrides")
      .select("id,room_type_id,stay_date,sellable_rooms,out_of_order_rooms,stop_sell,note,version,updated_at")
      .eq("hotel_id", hotelId).gte("stay_date", from).lte("stay_date", to).order("id")),
  ]);
  for (const r of [entries, observations, recos, snapshots, overrides]) if (r.error) throw translate(r.error);

  return {
    ...structure,
    entries: (entries.data ?? []).map((e: any) => ({
      id: e.id, roomTypeId: e.room_type_id, ratePlanId: e.rate_plan_id, stayDate: e.stay_date,
      rateAmount: num(e.rate_amount), minStay: num(e.min_stay), maxStay: num(e.max_stay),
      closedToArrival: !!e.closed_to_arrival, closedToDeparture: !!e.closed_to_departure, stopSell: !!e.stop_sell,
      origin: e.origin, version: e.version, updatedAt: e.updated_at,
    })),
    observations: (observations.data ?? []).map((o: any) => ({
      roomTypeId: o.room_type_id, ratePlanId: o.rate_plan_id, stayDate: o.stay_date, rateAmount: num(o.rate_amount),
      availabilityStatus: o.availability_status, snapshotAt: o.snapshot_at, sourceSystem: o.source_system,
    })),
    recommendations: (recos.data ?? []).map((r: any) => ({
      id: r.id, roomTypeId: r.room_type_id, ratePlanId: r.rate_plan_id, stayDate: r.stay_date,
      suggestedRate: num(r.suggested_bar), currentRate: num(r.current_bar), confidenceScore: num(r.confidence_score),
      dataQualityStatus: r.data_quality_status, explanation: r.explanation, status: r.recommendation_status,
    })),
    snapshots: (snapshots.data ?? []).map((s: any) => ({
      roomTypeId: s.room_type_id, stayDate: s.stay_date, snapshotAt: s.snapshot_at, sourceSystem: s.source_system,
      totalRooms: num(s.total_rooms), sellableRooms: num(s.sellable_rooms), roomsSold: num(s.rooms_sold),
      roomsAvailable: num(s.rooms_available), outOfOrderRooms: num(s.out_of_order_rooms),
    })),
    overrides: (overrides.data ?? []).map((o: any) => ({
      id: o.id, roomTypeId: o.room_type_id, stayDate: o.stay_date, sellableRooms: num(o.sellable_rooms),
      outOfOrderRooms: num(o.out_of_order_rooms), stopSell: !!o.stop_sell, note: o.note, version: o.version, updatedAt: o.updated_at,
    })),
  };
}

export interface RateEntryInput {
  roomTypeId: string;
  ratePlanId: string;
  stayDate: string;
  rateAmount: number | null;
  minStay: number | null;
  maxStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  stopSell: boolean;
  origin: CalendarEntry["origin"];
  sourceRecommendationId?: string | null;
  /** Version lue à l'écran ; null si la cellule n'existe pas encore. */
  expectedVersion: number | null;
}

export async function saveRateEntries(supabase: SupabaseClient, hotelId: string, entries: RateEntryInput[], reason: string | null) {
  const payload = entries.map((e) => ({
    room_type_id: e.roomTypeId, rate_plan_id: e.ratePlanId, stay_date: e.stayDate, rate_amount: e.rateAmount,
    min_stay: e.minStay, max_stay: e.maxStay, closed_to_arrival: e.closedToArrival, closed_to_departure: e.closedToDeparture,
    stop_sell: e.stopSell, origin: e.origin, source_recommendation_id: e.sourceRecommendationId ?? null,
    expected_version: e.expectedVersion,
  }));
  const { data, error } = await supabase.rpc("save_rate_calendar_entries", { p_hotel_id: hotelId, p_entries: payload, p_reason_text: reason });
  if (error) throw translate(error);
  return (data ?? []) as unknown[];
}

export interface InventoryInput {
  roomTypeId: string;
  stayDate: string;
  sellableRooms: number | null;
  outOfOrderRooms: number | null;
  stopSell: boolean;
  note: string | null;
  expectedVersion: number | null;
}

export async function saveInventoryOverrides(supabase: SupabaseClient, hotelId: string, entries: InventoryInput[], reason: string | null) {
  const payload = entries.map((e) => ({
    room_type_id: e.roomTypeId, stay_date: e.stayDate, sellable_rooms: e.sellableRooms, out_of_order_rooms: e.outOfOrderRooms,
    stop_sell: e.stopSell, note: e.note, expected_version: e.expectedVersion,
  }));
  const { data, error } = await supabase.rpc("save_inventory_overrides", { p_hotel_id: hotelId, p_entries: payload, p_reason_text: reason });
  if (error) throw translate(error);
  return (data ?? []) as unknown[];
}

export async function saveRule(supabase: SupabaseClient, hotelId: string, rule: StoredRule, reason: string | null) {
  const derived = rule.planNature === "derived";
  const { data, error } = await supabase.rpc("save_rate_plan_rule", {
    p_hotel_id: hotelId,
    p_rate_plan_id: rule.ratePlanId,
    p_plan_nature: rule.planNature,
    p_reference_rate_plan_id: derived ? rule.referenceRatePlanId : null,
    p_calculation_mode: derived ? rule.calculationMode : null,
    p_variation_value: derived ? rule.variationValue : null,
    p_rounding_rule: rule.roundingRule,
    p_floor_amount: rule.floorAmount,
    p_ceiling_amount: rule.ceilingAmount,
    p_relation_active: rule.relationActive,
    p_breakfast_included: rule.breakfastIncluded,
    p_cancellation_policy: rule.cancellationPolicy,
    p_min_stay_default: rule.minStayDefault,
    p_expected_version: rule.version,
    p_reason_text: reason,
  });
  if (error) throw translate(error);
  return data;
}

export interface PlanningAuditRow {
  id: string;
  entityType: "rate" | "inventory";
  stayDate: string;
  roomTypeId: string | null;
  ratePlanId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  origin: string;
  reason: string | null;
  createdAt: string;
}

export async function loadCellHistory(
  supabase: SupabaseClient, hotelId: string,
  cell: { entityType: "rate" | "inventory"; roomTypeId: string; ratePlanId?: string; stayDate: string },
): Promise<PlanningAuditRow[]> {
  let q = supabase.from("hotel_planning_audit_logs")
    .select("id,entity_type,stay_date,room_type_id,rate_plan_id,before_state,after_state,origin,reason_text,created_at")
    .eq("hotel_id", hotelId).eq("entity_type", cell.entityType).eq("room_type_id", cell.roomTypeId).eq("stay_date", cell.stayDate)
    .order("created_at", { ascending: false }).limit(30);
  if (cell.ratePlanId) q = q.eq("rate_plan_id", cell.ratePlanId);
  const { data, error } = await q;
  if (error) throw translate(error);
  return (data ?? []).map((r: any) => ({
    id: r.id, entityType: r.entity_type, stayDate: r.stay_date, roomTypeId: r.room_type_id, ratePlanId: r.rate_plan_id,
    before: r.before_state, after: r.after_state, origin: r.origin, reason: r.reason_text, createdAt: r.created_at,
  }));
}
