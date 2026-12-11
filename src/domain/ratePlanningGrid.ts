/**
 * Assemblage pur de la grille du planning tarifaire à partir des sources réelles :
 *   - planning Flowtym (hotel_rate_calendar_entries)  : ce que l'hôtel a décidé dans Flowtym ;
 *   - observations PMS importées (hotel_rate_plan_observations) : ce que le PMS affichait au snapshot ;
 *   - recommandations (daily_rate_intelligence)       : suggestions en attente de décision ;
 *   - inventaire importé (hotel_inventory_snapshots) et ajustements manuels (hotel_inventory_overrides).
 *
 * Aucune valeur n'est inventée : une cellule sans source reste vide (null).
 */

export interface RoomTypeRow { id: string; code: string; name: string; roomsCount: number | null; isActive: boolean }
export interface RatePlanRow { id: string; code: string; name: string; roomTypeId: string | null; isActive: boolean; refundable: boolean | null; mealPlan: string | null }

export interface CalendarEntry {
  id: string;
  roomTypeId: string;
  ratePlanId: string;
  stayDate: string;
  rateAmount: number | null;
  minStay: number | null;
  maxStay: number | null;
  closedToArrival: boolean;
  closedToDeparture: boolean;
  stopSell: boolean;
  origin: "manual" | "bulk" | "derived" | "recommendation";
  version: number;
  updatedAt: string;
}

export interface RateObservation {
  roomTypeId: string;
  ratePlanId: string;
  stayDate: string;
  rateAmount: number | null;
  availabilityStatus: string;
  snapshotAt: string;
  sourceSystem: string;
}

export interface Recommendation {
  id: string;
  roomTypeId: string | null;
  ratePlanId: string | null;
  stayDate: string;
  suggestedRate: number | null;
  currentRate: number | null;
  confidenceScore: number | null;
  dataQualityStatus: string;
  explanation: string | null;
  status: string;
}

export interface InventorySnapshot {
  roomTypeId: string | null;
  stayDate: string;
  snapshotAt: string;
  sourceSystem: string;
  totalRooms: number | null;
  sellableRooms: number | null;
  roomsSold: number | null;
  roomsAvailable: number | null;
  outOfOrderRooms: number | null;
}

export interface InventoryOverride {
  id: string;
  roomTypeId: string;
  stayDate: string;
  sellableRooms: number | null;
  outOfOrderRooms: number | null;
  stopSell: boolean;
  note: string | null;
  version: number;
  updatedAt: string;
}

export interface RateCell {
  key: string;
  roomTypeId: string;
  ratePlanId: string;
  stayDate: string;
  entry: CalendarEntry | null;
  observation: RateObservation | null;
  recommendation: Recommendation | null;
  /** Valeur affichée : Flowtym si saisie, sinon dernière observation PMS, sinon null. */
  displayedRate: number | null;
  displayedSource: "flowtym" | "pms" | null;
  /** Écart entre le planning Flowtym et la dernière observation PMS (null si l'une manque). */
  deltaVsPms: number | null;
}

export interface InventoryCell {
  key: string;
  roomTypeId: string;
  stayDate: string;
  physicalRooms: number | null;
  snapshot: InventorySnapshot | null;
  override: InventoryOverride | null;
  /** Capacité ouverte à la vente : ajustement manuel (stop sell = 0) > snapshot importé > inconnu. */
  capacity: number | null;
  capacitySource: "manual" | "imported" | null;
  /** Chambres vendues au dernier snapshot importé (null si inconnu). */
  roomsSold: number | null;
  /** Reste à vendre : capacité − vendues ; peut être négatif (surréservation), jamais écrêté. */
  remaining: number | null;
}

export const rateCellKey = (roomTypeId: string, ratePlanId: string, stayDate: string) => `${roomTypeId}::${ratePlanId}::${stayDate}`;
export const inventoryCellKey = (roomTypeId: string, stayDate: string) => `${roomTypeId}::${stayDate}`;

function latestBy<T>(rows: T[], key: (r: T) => string, at: (r: T) => string): Map<string, T> {
  const out = new Map<string, T>();
  for (const r of rows) {
    const k = key(r);
    const prev = out.get(k);
    if (!prev || at(r) > at(prev)) out.set(k, r);
  }
  return out;
}

/** Plans applicables à une typologie : plans globaux (roomTypeId null) et plans propres à la typologie. */
export function plansForRoomType(plans: RatePlanRow[], roomTypeId: string): RatePlanRow[] {
  return plans.filter((p) => p.roomTypeId === null || p.roomTypeId === roomTypeId);
}

export function buildRateCells(input: {
  roomTypes: RoomTypeRow[];
  ratePlans: RatePlanRow[];
  dates: string[];
  entries: CalendarEntry[];
  observations: RateObservation[];
  recommendations: Recommendation[];
}): Map<string, RateCell> {
  const entries = new Map(input.entries.map((e) => [rateCellKey(e.roomTypeId, e.ratePlanId, e.stayDate), e]));
  const observations = latestBy(input.observations, (o) => rateCellKey(o.roomTypeId, o.ratePlanId, o.stayDate), (o) => o.snapshotAt);
  const recos = new Map<string, Recommendation>();
  for (const r of input.recommendations) {
    if (r.status !== "pending" || !r.roomTypeId || !r.ratePlanId) continue;
    recos.set(rateCellKey(r.roomTypeId, r.ratePlanId, r.stayDate), r);
  }
  const cells = new Map<string, RateCell>();
  for (const rt of input.roomTypes) {
    for (const plan of plansForRoomType(input.ratePlans, rt.id)) {
      for (const d of input.dates) {
        const key = rateCellKey(rt.id, plan.id, d);
        const entry = entries.get(key) ?? null;
        const observation = observations.get(key) ?? null;
        const obsRate = observation && observation.availabilityStatus === "available" ? observation.rateAmount : null;
        const flowtymRate = entry?.rateAmount ?? null;
        cells.set(key, {
          key, roomTypeId: rt.id, ratePlanId: plan.id, stayDate: d,
          entry, observation, recommendation: recos.get(key) ?? null,
          displayedRate: flowtymRate ?? obsRate,
          displayedSource: flowtymRate !== null ? "flowtym" : obsRate !== null ? "pms" : null,
          deltaVsPms: flowtymRate !== null && obsRate !== null ? Math.round((flowtymRate - obsRate) * 100) / 100 : null,
        });
      }
    }
  }
  return cells;
}

export function buildInventoryCells(input: {
  roomTypes: RoomTypeRow[];
  dates: string[];
  snapshots: InventorySnapshot[];
  overrides: InventoryOverride[];
}): Map<string, InventoryCell> {
  const snaps = latestBy(
    input.snapshots.filter((s) => s.roomTypeId !== null),
    (s) => inventoryCellKey(s.roomTypeId as string, s.stayDate),
    (s) => s.snapshotAt,
  );
  const overrides = new Map(input.overrides.map((o) => [inventoryCellKey(o.roomTypeId, o.stayDate), o]));
  const cells = new Map<string, InventoryCell>();
  for (const rt of input.roomTypes) {
    for (const d of input.dates) {
      const key = inventoryCellKey(rt.id, d);
      const snapshot = snaps.get(key) ?? null;
      const override = overrides.get(key) ?? null;
      const manual = override ? (override.stopSell ? 0 : override.sellableRooms) : null;
      const imported = snapshot?.sellableRooms ?? null;
      const capacity = manual ?? imported;
      const roomsSold = snapshot?.roomsSold ?? null;
      let remaining: number | null = null;
      if (capacity !== null && roomsSold !== null) remaining = capacity - roomsSold;
      else if (manual === null && snapshot?.roomsAvailable != null) remaining = snapshot.roomsAvailable;
      cells.set(key, {
        key, roomTypeId: rt.id, stayDate: d,
        physicalRooms: rt.roomsCount ?? snapshot?.totalRooms ?? null,
        snapshot, override,
        capacity,
        capacitySource: manual !== null ? "manual" : imported !== null ? "imported" : null,
        roomsSold,
        remaining,
      });
    }
  }
  return cells;
}

/** Résumé honnête de la couverture des données sur la fenêtre affichée. */
export function summarizeCoverage(cells: Iterable<RateCell>) {
  let total = 0, flowtym = 0, pms = 0, empty = 0, pendingRecos = 0, divergent = 0;
  for (const c of cells) {
    total++;
    if (c.displayedSource === "flowtym") flowtym++;
    else if (c.displayedSource === "pms") pms++;
    else empty++;
    if (c.recommendation) pendingRecos++;
    if (c.deltaVsPms !== null && c.deltaVsPms !== 0) divergent++;
  }
  return { total, flowtym, pms, empty, pendingRecos, divergent };
}
