/**
 * FLOWTYM RMS — référentiel unique de calcul des indicateurs hôteliers.
 *
 * Ce module est la seule implémentation des KPI. Il est importé tel quel par
 * l'Edge Function `revenue-api` (Deno) et par le frontend via
 * `src/domain/revenueMetrics.ts`. Les définitions métier sont documentées dans
 * `docs/KPI_DICTIONARY.md` ; toute modification d'une formule doit mettre à jour
 * ce document et les tests `src/domain/kpi.test.ts`.
 *
 * Conventions :
 * - `null` signifie « non calculable » (dénominateur nul, donnée absente ou
 *   incohérente). Zéro reste une valeur observée valide.
 * - Aucune fonction ne lit l'horloge : la date de référence (`asOf`) est
 *   toujours un paramètre, pour que les calculs soient rejouables.
 * - Les agrégats sur plusieurs jours ou typologies se calculent en sommant
 *   numérateurs et dénominateurs, jamais en moyennant des ratios.
 */

export type NullableMetric = number | null;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function isNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function safeDivide(numerator: number, denominator: number): NullableMetric {
  if (!isNonNegative(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null;
  return numerator / denominator;
}

// ---------------------------------------------------------------------------
// Capacité
// ---------------------------------------------------------------------------

/**
 * Chambres-nuits disponibles à la vente = parc physique − chambres hors service
 * (OOO). Les chambres hors commercialisation temporaire (OOS) restent vendables
 * au sens du dénominateur standard et ne sont donc pas retirées.
 */
export function calculateAvailableRoomNights(physicalRoomNights: number, outOfOrderRoomNights = 0): NullableMetric {
  if (!isNonNegative(physicalRoomNights) || !isNonNegative(outOfOrderRoomNights)) return null;
  if (outOfOrderRoomNights > physicalRoomNights) return null;
  return physicalRoomNights - outOfOrderRoomNights;
}

// ---------------------------------------------------------------------------
// Indicateurs de performance
// ---------------------------------------------------------------------------

/** Taux d'occupation (%) = chambres-nuits vendues / chambres-nuits disponibles × 100. */
export function calculateOccupancyPct(roomNightsSold: number, availableRoomNights: number): NullableMetric {
  const ratio = safeDivide(roomNightsSold, availableRoomNights);
  if (ratio === null || roomNightsSold > availableRoomNights) return null;
  return ratio * 100;
}

/** ADR = chiffre d'affaires hébergement net / chambres-nuits vendues. */
export function calculateAdr(roomRevenueNet: number, roomNightsSold: number): NullableMetric {
  return safeDivide(roomRevenueNet, roomNightsSold);
}

/** RevPAR = chiffre d'affaires hébergement net / chambres-nuits disponibles. */
export function calculateRevpar(roomRevenueNet: number, availableRoomNights: number): NullableMetric {
  return safeDivide(roomRevenueNet, availableRoomNights);
}

/** TRevPAR = chiffre d'affaires total net (hébergement + annexes) / chambres-nuits disponibles. */
export function calculateTrevpar(totalRevenueNet: number, availableRoomNights: number): NullableMetric {
  return safeDivide(totalRevenueNet, availableRoomNights);
}

/** Durée moyenne de séjour = chambres-nuits / nombre de réservations (séjours). */
export function calculateAlos(roomNights: number, stays: number): NullableMetric {
  if (!isNonNegativeInteger(stays)) return null;
  return safeDivide(roomNights, stays);
}

/**
 * Taux d'annulation (%) = chambres-nuits annulées / chambres-nuits réservées
 * brutes (avant annulation) sur la même période de réservation.
 */
export function calculateCancellationRatePct(cancelledRoomNights: number, grossBookedRoomNights: number): NullableMetric {
  const ratio = safeDivide(cancelledRoomNights, grossBookedRoomNights);
  if (ratio === null || cancelledRoomNights > grossBookedRoomNights) return null;
  return ratio * 100;
}

/** Délai de réservation moyen (jours), pondéré par les chambres-nuits. */
export function calculateWeightedLeadTimeDays(rows: Array<{ leadTimeDays: number; roomNights: number }>): NullableMetric {
  let weighted = 0;
  let total = 0;
  for (const row of rows) {
    if (!isNonNegative(row.leadTimeDays) || !isNonNegative(row.roomNights)) return null;
    weighted += row.leadTimeDays * row.roomNights;
    total += row.roomNights;
  }
  return total > 0 ? weighted / total : null;
}

/**
 * Contrôle de cohérence : RevPAR doit être égal à TO × ADR / 100 (à l'arrondi
 * près). Utilisé pour rejeter des imports dont les trois valeurs déclarées se
 * contredisent.
 */
export function isRevparConsistent(revpar: number, occupancyPct: number, adr: number, toleranceAbs = 0.05): boolean {
  if (![revpar, occupancyPct, adr].every(Number.isFinite)) return false;
  return Math.abs(revpar - occupancyPct * adr / 100) <= toleranceAbs;
}

// ---------------------------------------------------------------------------
// Agrégation
// ---------------------------------------------------------------------------

export interface DailyPerformanceRow {
  stayDate: string;
  roomNightsSold: number;
  availableRoomNights: number;
  roomRevenueNet: number;
  totalRevenueNet?: number | null;
}

export interface PerformanceSummary {
  days: number;
  roomNightsSold: number;
  availableRoomNights: number;
  roomRevenueNet: number;
  occupancyPct: NullableMetric;
  adr: NullableMetric;
  revpar: NullableMetric;
  trevpar: NullableMetric;
}

/**
 * Agrège des lignes journalières (ou par typologie) en sommant les
 * composantes, puis recalcule les ratios. Moyenner des ADR journaliers donne
 * un résultat faux dès que les volumes diffèrent : cette fonction l'interdit.
 * Retourne null si une ligne est invalide plutôt que de l'ignorer en silence.
 */
export function summarizePerformance(rows: DailyPerformanceRow[]): PerformanceSummary | null {
  let roomNightsSold = 0;
  let availableRoomNights = 0;
  let roomRevenueNet = 0;
  let totalRevenueNet = 0;
  let totalRevenueKnown = rows.length > 0;
  for (const row of rows) {
    if (!isNonNegative(row.roomNightsSold) || !isNonNegative(row.availableRoomNights) ||
        !isNonNegative(row.roomRevenueNet) || row.roomNightsSold > row.availableRoomNights) {
      return null;
    }
    roomNightsSold += row.roomNightsSold;
    availableRoomNights += row.availableRoomNights;
    roomRevenueNet += row.roomRevenueNet;
    if (isNonNegative(row.totalRevenueNet)) totalRevenueNet += row.totalRevenueNet;
    else totalRevenueKnown = false;
  }
  return {
    days: new Set(rows.map((row) => row.stayDate)).size,
    roomNightsSold,
    availableRoomNights,
    roomRevenueNet,
    occupancyPct: calculateOccupancyPct(roomNightsSold, availableRoomNights),
    adr: calculateAdr(roomRevenueNet, roomNightsSold),
    revpar: calculateRevpar(roomRevenueNet, availableRoomNights),
    trevpar: totalRevenueKnown ? calculateTrevpar(totalRevenueNet, availableRoomNights) : null,
  };
}

// ---------------------------------------------------------------------------
// Variations
// ---------------------------------------------------------------------------

/** Variation relative (%) = (actuel − référence) / |référence| × 100 ; null si la référence est nulle. */
export function calculateVariationPct(current: number | null, reference: number | null): NullableMetric {
  if (current === null || reference === null || !Number.isFinite(current) || !Number.isFinite(reference) || reference === 0) {
    return null;
  }
  return (current - reference) / Math.abs(reference) * 100;
}

/**
 * Variation absolue. Pour un taux d'occupation, elle s'exprime en points
 * (65 % → 70 % = +5 pts), jamais en pourcentage.
 */
export function calculateVariationPoints(current: number | null, reference: number | null): NullableMetric {
  if (current === null || reference === null || !Number.isFinite(current) || !Number.isFinite(reference)) return null;
  return current - reference;
}

// ---------------------------------------------------------------------------
// Carnet (OTB) et pickup
// ---------------------------------------------------------------------------

/** Photo horodatée du carnet pour une nuitée (et éventuellement une typologie). */
export interface OtbSnapshot {
  snapshotAt: string;
  roomsOtb: number;
  revenueOtb?: number | null;
}

function parseInstant(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Carnet connu à l'instant `asOf` : dernière photo prise au plus tard à
 * `asOf`, et pas plus ancienne que `maxAgeHours`. Les photos postérieures sont
 * ignorées (aucune fuite d'information future).
 */
export function otbAsOf(snapshots: OtbSnapshot[], asOf: string, maxAgeHours: number): OtbSnapshot | null {
  const reference = parseInstant(asOf);
  if (reference === null || !Number.isFinite(maxAgeHours) || maxAgeHours < 0) return null;
  let best: OtbSnapshot | null = null;
  let bestMs = -Infinity;
  for (const snapshot of snapshots) {
    const ms = parseInstant(snapshot.snapshotAt);
    if (ms === null || ms > reference || reference - ms > maxAgeHours * HOUR_MS) continue;
    if (!isNonNegativeInteger(snapshot.roomsOtb)) continue;
    if (ms > bestMs) {
      best = snapshot;
      bestMs = ms;
    }
  }
  return best;
}

/**
 * Pickup net entre deux photos : OTB(courant) − OTB(référence). Il intègre
 * déjà annulations, modifications et no-show retirés du carnet.
 */
export function calculateNetPickup(currentOtb: number, previousOtb: number): NullableMetric {
  if (!isNonNegativeInteger(currentOtb) || !isNonNegativeInteger(previousOtb)) return null;
  return currentOtb - previousOtb;
}

/**
 * Pickup net reconstitué à partir des mouvements d'une fenêtre :
 * nouvelles chambres − annulées + déplacées vers cette nuitée − déplacées hors
 * de cette nuitée.
 */
export function calculateNetPickupFromMovements(
  newRoomsBooked: number,
  cancelledRooms: number,
  movedInRooms = 0,
  movedOutRooms = 0,
): NullableMetric {
  const values = [newRoomsBooked, cancelledRooms, movedInRooms, movedOutRooms];
  if (!values.every(isNonNegativeInteger)) return null;
  return newRoomsBooked - cancelledRooms + movedInRooms - movedOutRooms;
}

/** Pickup brut = nouvelles chambres réservées dans la fenêtre, avant annulations. */
export function calculateGrossPickup(newRoomsBooked: number): NullableMetric {
  return isNonNegativeInteger(newRoomsBooked) ? newRoomsBooked : null;
}

export interface PickupWindowResult {
  windowDays: number;
  referenceAt: string;
  currentSnapshotAt: string | null;
  referenceSnapshotAt: string | null;
  netPickupRooms: NullableMetric;
  revenuePickup: NullableMetric;
  /** Raison explicite lorsque la valeur n'est pas calculable. */
  missingReason: "no_current_snapshot" | "no_reference_snapshot" | null;
}

/**
 * Pickup net J-k par différence de photos horodatées :
 * OTB connu à `asOf` − OTB connu à `asOf − k jours`.
 * La photo de référence doit dater de moins de `toleranceHours` avant
 * l'instant de référence ; sinon la valeur est inconnue (on ne compare pas une
 * photo de J-9 à une fenêtre J-7).
 */
export function calculatePickupWindow(
  snapshots: OtbSnapshot[],
  asOf: string,
  windowDays: number,
  toleranceHours: number,
): PickupWindowResult {
  const asOfMs = parseInstant(asOf);
  const referenceAt = asOfMs === null ? asOf : new Date(asOfMs - windowDays * DAY_MS).toISOString();
  const current = otbAsOf(snapshots, asOf, toleranceHours);
  const reference = asOfMs === null ? null : otbAsOf(snapshots, referenceAt, toleranceHours);
  const result: PickupWindowResult = {
    windowDays,
    referenceAt,
    currentSnapshotAt: current?.snapshotAt ?? null,
    referenceSnapshotAt: reference?.snapshotAt ?? null,
    netPickupRooms: null,
    revenuePickup: null,
    missingReason: null,
  };
  if (!current) return { ...result, missingReason: "no_current_snapshot" };
  if (!reference || reference.snapshotAt === current.snapshotAt) return { ...result, missingReason: "no_reference_snapshot" };
  result.netPickupRooms = calculateNetPickup(current.roomsOtb, reference.roomsOtb);
  if (typeof current.revenueOtb === "number" && typeof reference.revenueOtb === "number" &&
      Number.isFinite(current.revenueOtb) && Number.isFinite(reference.revenueOtb)) {
    result.revenuePickup = current.revenueOtb - reference.revenueOtb;
  }
  return result;
}

/** Fenêtres standard J-1, J-3, J-7. */
export function calculateStandardPickups(
  snapshots: OtbSnapshot[],
  asOf: string,
  toleranceHours: number,
): Record<"d1" | "d3" | "d7", PickupWindowResult> {
  return {
    d1: calculatePickupWindow(snapshots, asOf, 1, toleranceHours),
    d3: calculatePickupWindow(snapshots, asOf, 3, toleranceHours),
    d7: calculatePickupWindow(snapshots, asOf, 7, toleranceHours),
  };
}

/** Délai (jours entiers) entre l'instant d'observation et la nuitée. Négatif si la nuitée est passée. */
export function calculateLeadDays(asOf: string, stayDate: string): number | null {
  const asOfMs = parseInstant(asOf);
  const stayMs = parseInstant(`${stayDate}T00:00:00Z`);
  if (asOfMs === null || stayMs === null) return null;
  const asOfDay = Date.UTC(new Date(asOfMs).getUTCFullYear(), new Date(asOfMs).getUTCMonth(), new Date(asOfMs).getUTCDate());
  return Math.round((stayMs - asOfDay) / DAY_MS);
}

/**
 * Pace : écart entre le carnet actuel et le carnet de référence au même délai
 * (même date l'an dernier, STLY, ou budget de montée en charge).
 */
export function calculatePace(currentOtb: number, referenceOtbSameLead: number): { roomsDelta: NullableMetric; pct: NullableMetric } {
  if (!isNonNegativeInteger(currentOtb) || !isNonNegativeInteger(referenceOtbSameLead)) return { roomsDelta: null, pct: null };
  return {
    roomsDelta: currentOtb - referenceOtbSameLead,
    pct: calculateVariationPct(currentOtb, referenceOtbSameLead),
  };
}

// ---------------------------------------------------------------------------
// Prévision : métriques d'erreur
// ---------------------------------------------------------------------------

function paired(actual: number[], forecast: number[]): Array<[number, number]> | null {
  if (actual.length === 0 || actual.length !== forecast.length) return null;
  if (![...actual, ...forecast].every(Number.isFinite)) return null;
  return actual.map((a, i) => [a, forecast[i]]);
}

/** WAPE = Σ|réel − prévu| / Σ|réel| ; indéfini si Σ|réel| = 0. */
export function calculateWape(actual: number[], forecast: number[]): NullableMetric {
  const pairs = paired(actual, forecast);
  if (!pairs) return null;
  const denominator = pairs.reduce((s, [a]) => s + Math.abs(a), 0);
  if (denominator === 0) return null;
  return pairs.reduce((s, [a, f]) => s + Math.abs(a - f), 0) / denominator;
}

/** Biais (%) = Σ(prévu − réel) / Σ réel × 100 ; positif = surprévision. */
export function calculateBiasPct(actual: number[], forecast: number[]): NullableMetric {
  const pairs = paired(actual, forecast);
  if (!pairs) return null;
  const denominator = pairs.reduce((s, [a]) => s + a, 0);
  if (denominator === 0) return null;
  return pairs.reduce((s, [a, f]) => s + f - a, 0) / denominator * 100;
}

export function calculateMae(actual: number[], forecast: number[]): NullableMetric {
  const pairs = paired(actual, forecast);
  if (!pairs) return null;
  return pairs.reduce((s, [a, f]) => s + Math.abs(a - f), 0) / pairs.length;
}

export function calculateRmse(actual: number[], forecast: number[]): NullableMetric {
  const pairs = paired(actual, forecast);
  if (!pairs) return null;
  return Math.sqrt(pairs.reduce((s, [a, f]) => s + (a - f) ** 2, 0) / pairs.length);
}

// ---------------------------------------------------------------------------
// Statistiques de base
// ---------------------------------------------------------------------------

export function calculateMedian(values: number[]): NullableMetric {
  if (values.length === 0 || !values.every(Number.isFinite)) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function calculateQuantile(values: number[], q: number): NullableMetric {
  if (values.length === 0 || !values.every(Number.isFinite) || q < 0 || q > 1) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

// ---------------------------------------------------------------------------
// Concurrence
// ---------------------------------------------------------------------------

export interface ComparableRateObservation {
  rate: number | null;
  availability: "available" | "sold_out" | "unknown" | "not_comparable" | "error";
  observedAt: string;
  currency: string;
  roomType?: string | null;
  ratePlan?: string | null;
  losNights?: number | null;
  guests?: number | null;
  isTargetHotel?: boolean;
}

export interface CompsetCriteria {
  asOf: string;
  maxAgeHours: number;
  currency: string;
  roomType?: string;
  ratePlan?: string;
  losNights?: number;
  guests?: number;
}

export interface CompsetSummary {
  median: number | null;
  average: number | null;
  minimum: number | null;
  maximum: number | null;
  availableCount: number;
  soldOutCount: number;
  excludedCount: number;
}

/**
 * Synthèse des tarifs concurrents comparables (même devise, typologie, plan,
 * durée, occupants, observation fraîche). Les concurrents complets sont
 * comptés à part et n'entrent pas dans la médiane.
 */
export function calculateCompsetSummary(
  observations: ComparableRateObservation[],
  criteria: CompsetCriteria,
): CompsetSummary {
  const now = Date.parse(criteria.asOf);
  const rates: number[] = [];
  let soldOutCount = 0;
  let excludedCount = 0;

  for (const item of observations) {
    const ageHours = (now - Date.parse(item.observedAt)) / HOUR_MS;
    const comparable =
      !item.isTargetHotel &&
      item.currency === criteria.currency &&
      (criteria.roomType === undefined || item.roomType === criteria.roomType) &&
      (criteria.ratePlan === undefined || item.ratePlan === criteria.ratePlan) &&
      (criteria.losNights === undefined || item.losNights === criteria.losNights) &&
      (criteria.guests === undefined || item.guests === criteria.guests) &&
      Number.isFinite(ageHours) && ageHours >= 0 && ageHours <= criteria.maxAgeHours;

    if (!comparable) {
      excludedCount++;
      continue;
    }
    if (item.availability === "sold_out") {
      soldOutCount++;
      continue;
    }
    if (item.availability !== "available" || item.rate === null || !isNonNegative(item.rate) || item.rate === 0) {
      excludedCount++;
      continue;
    }
    rates.push(item.rate);
  }

  return {
    median: calculateMedian(rates),
    average: rates.length ? rates.reduce((s, n) => s + n, 0) / rates.length : null,
    minimum: rates.length ? Math.min(...rates) : null,
    maximum: rates.length ? Math.max(...rates) : null,
    availableCount: rates.length,
    soldOutCount,
    excludedCount,
  };
}

/**
 * Indice de prix publié (100 = aligné) = tarif public de l'hôtel / médiane des
 * tarifs publics comparables × 100. Ce n'est PAS l'ARI de STR, qui compare des
 * ADR réalisés : FLOWTYM ne dispose pas des ADR des concurrents.
 */
export function calculatePublishedRateIndex(ownRate: number, compsetMedian: number | null): NullableMetric {
  if (compsetMedian === null || !isNonNegative(ownRate) || ownRate === 0) return null;
  const ratio = safeDivide(ownRate, compsetMedian);
  return ratio === null ? null : ratio * 100;
}
