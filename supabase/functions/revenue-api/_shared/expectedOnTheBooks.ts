/**
 * FLOWTYM RMS — carnet « attendu » : chaque réservation active pondérée par sa probabilité
 * d'aller jusqu'à l'arrivée, estimée sur les annulations déjà observées.
 *
 * Pourquoi : à l'hôtel pilote, des grossistes déposent des réservations pour des demandes de
 * visa puis les annulent vers J-3 (export D-EDGE réel du 11/12/2026 : jusqu'à 207 chambres
 * actives une nuit pour 45). Le carnet brut n'est alors pas une occupation.
 *
 * Méthode (actuarielle, déterministe, sans paramètre caché) :
 * 1. Le délai avant arrivée est découpé en tranches (LEAD_BUCKETS, en jours).
 * 2. Pour une tranche [a, b[ et un canal, sont « exposées » les réservations qui existaient
 *    et n'étaient pas annulées quand il restait b jours, ET dont toute la tranche est déjà
 *    observée (il reste aujourd'hui au plus a jours avant leur arrivée). La survie de la
 *    tranche = 1 − annulées dans la tranche / exposées.
 * 3. Moins de `minExposed` exposées pour un canal : la tranche reprend la survie tous canaux
 *    (signalé). Moins de `minExposed` tous canaux : survie inconnue (basis "unknown").
 * 4. Probabilité de séjour d'une réservation à J-d = produit des survies des tranches qui
 *    restent à traverser ; la tranche en cours est comptée au prorata du temps qui reste.
 *    Une tranche inconnue n'est PAS devinée : elle ne retire rien (on ne retire que les
 *    annulations réellement observées) et la réservation est comptée dans
 *    `roomsWithUnestimatedSlices`. Le carnet attendu est alors un plafond pour ces chambres.
 * 5. Carnet attendu d'une nuit = somme des chambres × probabilité ; jamais au-dessus du brut.
 *    Écart type indicatif = racine de Σ p(1−p) × chambres (incertitude d'échantillonnage des
 *    séjours seulement : l'erreur d'estimation des taux n'y est pas).
 *
 * Limites : no-show non observé (aucun statut dans les exports) ; une réservation modifiée est
 * prise dans son état actuel ; avec un export limité aux arrivées futures, les tranches courtes
 * (J-3 à J-0) ne sont observées que sur les arrivées des tout prochains jours. Voir
 * docs/EXPECTED_ON_THE_BOOKS.md.
 */

const DAY_MS = 86_400_000;

/** Bornes des tranches de délai (jours avant l'arrivée), du plus court au plus long. */
export const LEAD_BUCKETS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4], [4, 7], [7, 14], [14, 30], [30, 60], [60, 90], [90, 180], [180, 730],
];

export interface ExpectedBookingRow {
  reservation_key: string;
  status: string;
  booked_at?: string | null;
  cancelled_at?: string | null;
  arrival_date: string;
  departure_date: string;
  rooms_count: number | string | null;
  channel?: string | null;
}

export interface BucketSurvival {
  fromDays: number;
  toDays: number;
  exposedRooms: number;
  cancelledRooms: number;
  /** null : moins de `minExposed` chambres exposées (pour ce canal ou tous canaux). */
  survival: number | null;
  /** "channel" : estimée sur le canal ; "pooled" : reprise de tous canaux ; "unknown". */
  basis: "channel" | "pooled" | "unknown";
}

export interface ChannelCurve {
  channel: string;
  buckets: BucketSurvival[];
  /** Probabilité qu'une réservation faite à J-180 aille jusqu'à l'arrivée (null si une tranche est inconnue). */
  survivalFrom180: number | null;
}

export interface ExpectedNight {
  stayDate: string;
  rawRoomsOtb: number;
  expectedRoomsOtb: number;
  /**
   * Chambres dont le parcours restant traverse une tranche sans estimation : pour elles, le
   * carnet attendu ne retire que le risque des tranches estimées (c'est un plafond).
   */
  roomsWithUnestimatedSlices: number;
  standardDeviationRooms: number;
}

export interface ExpectedOnTheBooksResult {
  asOf: string;
  method: "actuarial_cancellation_by_channel_and_lead_v1";
  minExposed: number;
  pooled: ChannelCurve;
  channels: ChannelCurve[];
  nights: ExpectedNight[];
  /** Chambres-nuits actives sur la période, brutes et attendues, par canal (du plus gros écart au plus petit). */
  channelSummary: Array<{ channel: string; rawRoomNights: number; expectedRoomNights: number; roomNightsWithUnestimatedSlices: number }>;
  /** Plus long délai avant arrivée observé pour une tranche courte : si l'export ne contient que des arrivées futures, rappel du biais. */
  warnings: string[];
}

export interface ExpectedOptions {
  asOf: string;
  startDate: string;
  endDate: string;
  minExposed?: number;
}

const ms = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const arrivalMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const rooms = (r: ExpectedBookingRow) => {
  const n = Number(r.rooms_count ?? 1);
  return Number.isFinite(n) && n > 0 ? n : 1;
};
const channelOf = (r: ExpectedBookingRow) => (r.channel ?? "").trim() || "Canal inconnu";
const ACTIVE = new Set(["confirmed", "checked_out"]);

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Exposition et annulations par tranche, sur un ensemble de réservations. */
function countBuckets(rows: ExpectedBookingRow[], asOfMs: number): Array<{ exposed: number; cancelled: number }> {
  return LEAD_BUCKETS.map(([a, b]) => {
    let exposed = 0, cancelled = 0;
    for (const r of rows) {
      const arr = arrivalMs(r.arrival_date);
      const booked = ms(r.booked_at);
      if (!Number.isFinite(arr) || booked === null) continue;
      // Tranche entièrement observée : il reste au plus a jours avant l'arrivée.
      if ((arr - asOfMs) / DAY_MS > a) continue;
      const start = arr - b * DAY_MS, end = arr - a * DAY_MS;
      // La réservation existait au début de la tranche (la tranche la plus longue accueille
      // aussi les réservations faites pendant celle-ci : il n'y a rien avant).
      const isLongest = b === LEAD_BUCKETS[LEAD_BUCKETS.length - 1][1];
      if (booked > (isLongest ? end : start)) continue;
      const cancelledAt = r.status === "cancelled" ? ms(r.cancelled_at) : null;
      if (r.status === "cancelled" && cancelledAt === null) continue; // date d'annulation inconnue : inexploitable
      if (cancelledAt !== null && cancelledAt <= start && !isLongest) continue; // déjà annulée avant la tranche
      const n = rooms(r);
      exposed += n;
      if (cancelledAt !== null && cancelledAt <= end && (isLongest || cancelledAt > start)) cancelled += n;
    }
    return { exposed, cancelled };
  });
}

function curve(channel: string, counts: Array<{ exposed: number; cancelled: number }>, minExposed: number, pooled: BucketSurvival[] | null): ChannelCurve {
  const buckets: BucketSurvival[] = LEAD_BUCKETS.map(([a, b], i) => {
    const { exposed, cancelled } = counts[i];
    if (exposed >= minExposed) return { fromDays: a, toDays: b, exposedRooms: exposed, cancelledRooms: cancelled, survival: 1 - cancelled / exposed, basis: "channel" };
    const p = pooled?.[i];
    if (p && p.survival !== null) return { fromDays: a, toDays: b, exposedRooms: exposed, cancelledRooms: cancelled, survival: p.survival, basis: "pooled" };
    return { fromDays: a, toDays: b, exposedRooms: exposed, cancelledRooms: cancelled, survival: null, basis: "unknown" };
  });
  return { channel, buckets, survivalFrom180: probabilityToArrive(buckets, 180) };
}

/**
 * Probabilité d'aller jusqu'à l'arrivée quand il reste `leadDays` jours, sur les seules
 * tranches estimées ; `crossesUnknown` : une tranche restante n'a pas d'estimation.
 */
export function observedSurvival(buckets: BucketSurvival[], leadDays: number): { probability: number; crossesUnknown: boolean } {
  let probability = 1, crossesUnknown = false;
  for (const bk of buckets) {
    if (leadDays <= bk.fromDays) continue;
    const share = Math.min(1, (leadDays - bk.fromDays) / (bk.toDays - bk.fromDays));
    if (bk.survival === null) { crossesUnknown = true; continue; }
    probability *= Math.pow(bk.survival, share);
  }
  return { probability, crossesUnknown };
}

/** Probabilité stricte : null dès qu'une tranche restante est inconnue. */
export function probabilityToArrive(buckets: BucketSurvival[], leadDays: number): number | null {
  const r = observedSurvival(buckets, leadDays);
  return r.crossesUnknown ? null : r.probability;
}

/**
 * Carnet brut et carnet attendu par nuit, à partir de l'état courant des réservations
 * (une ligne par réservation, état connu à `asOf`).
 */
export function computeExpectedOnTheBooks(rows: ExpectedBookingRow[], options: ExpectedOptions): ExpectedOnTheBooksResult {
  const asOfMs = ms(options.asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const minExposed = options.minExposed ?? 20;
  const known = rows.filter((r) => (ms(r.booked_at) ?? Infinity) <= asOfMs);

  const pooled = curve("Tous canaux", countBuckets(known, asOfMs), minExposed, null);
  const byChannel = new Map<string, ExpectedBookingRow[]>();
  for (const r of known) byChannel.set(channelOf(r), [...(byChannel.get(channelOf(r)) ?? []), r]);
  const channels = [...byChannel.entries()]
    .map(([name, list]) => curve(name, countBuckets(list, asOfMs), minExposed, pooled.buckets))
    .sort((x, y) => x.channel.localeCompare(y.channel));
  const curveOf = new Map(channels.map((c) => [c.channel, c]));

  const nights = new Map<string, { raw: number; expected: number; unknown: number; variance: number }>();
  for (let d = options.startDate; d <= options.endDate; d = addDays(d, 1)) nights.set(d, { raw: 0, expected: 0, unknown: 0, variance: 0 });

  const perChannel = new Map<string, { raw: number; expected: number; unknown: number }>();
  for (const r of known) {
    if (!ACTIVE.has(r.status)) continue;
    const lead = Math.max(0, (arrivalMs(r.arrival_date) - asOfMs) / DAY_MS);
    const { probability: p, crossesUnknown } = observedSurvival(curveOf.get(channelOf(r))!.buckets, lead);
    const n = rooms(r);
    const ch = perChannel.get(channelOf(r)) ?? { raw: 0, expected: 0, unknown: 0 };
    for (let d = r.arrival_date; d < r.departure_date; d = addDays(d, 1)) {
      const night = nights.get(d);
      if (!night) continue;
      night.raw += n; ch.raw += n;
      night.expected += n * p; ch.expected += n * p;
      night.variance += n * p * (1 - p);
      if (crossesUnknown) { night.unknown += n; ch.unknown += n; }
    }
    perChannel.set(channelOf(r), ch);
  }

  const warnings: string[] = [];
  const pastArrivals = known.some((r) => arrivalMs(r.arrival_date) < asOfMs - 7 * DAY_MS);
  if (!pastArrivals) {
    warnings.push("Aucune arrivée passée dans les données : les tranches courtes (J-7 à J-0) ne sont observées que sur les arrivées des prochains jours ; les annulations tardives des autres réservations ne sont pas encore survenues. Fournir un export incluant les séjours passés.");
  }
  const unknownSlices = pooled.buckets.filter((b) => b.basis === "unknown").map((b) => `J-${b.toDays} à J-${b.fromDays}`);
  if (unknownSlices.length) warnings.push(`Tranches sans estimation (moins de ${minExposed} chambres exposées, tous canaux) : ${unknownSlices.join(", ")}. Elles ne retirent rien : pour les chambres qui les traversent, le carnet attendu est un plafond.`);

  return {
    asOf: options.asOf,
    method: "actuarial_cancellation_by_channel_and_lead_v1",
    minExposed,
    pooled,
    channels,
    nights: [...nights.entries()].map(([stayDate, v]) => ({
      stayDate,
      rawRoomsOtb: v.raw,
      expectedRoomsOtb: Math.round(v.expected * 10) / 10,
      roomsWithUnestimatedSlices: v.unknown,
      standardDeviationRooms: Math.round(Math.sqrt(v.variance) * 10) / 10,
    })),
    channelSummary: [...perChannel.entries()]
      .map(([channel, v]) => ({ channel, rawRoomNights: v.raw, expectedRoomNights: Math.round(v.expected * 10) / 10, roomNightsWithUnestimatedSlices: v.unknown }))
      .filter((c) => c.rawRoomNights > 0)
      .sort((a, b) => (b.rawRoomNights - b.expectedRoomNights) - (a.rawRoomNights - a.expectedRoomNights)),
    warnings,
  };
}

export interface ExpectedOnTheBooksSummary {
  status: "available" | "no_future_nights" | "no_reservations";
  /** Source dont les réservations sont pondérées. */
  sourceSystem: string | null;
  /**
   * "reference" : source complète configurée (tout l'hôtel) ; "partial_source" : une seule source
   * partielle (canal / channel manager), pas tout l'hôtel : à lire comme le carnet de cette source.
   */
  perimeter: "reference" | "partial_source" | null;
  result: ExpectedOnTheBooksResult | null;
}

/**
 * Carnet attendu prêt à afficher, sur une seule source : la référence si elle est configurée,
 * sinon la source qui compte le plus de réservations (périmètre partiel, signalé).
 * `rows` doit contenir l'état courant des réservations, arrivées passées comprises (au moins
 * l'année écoulée) : ce sont elles qui donnent les taux d'annulation des tranches courtes.
 */
export function summarizeExpectedOnTheBooks(
  rows: Array<ExpectedBookingRow & { source_system: string }>,
  options: ExpectedOptions & { referenceSource: string | null },
): ExpectedOnTheBooksSummary {
  const asOfDate = options.asOf.slice(0, 10);
  const startDate = options.startDate > asOfDate ? options.startDate : asOfDate;
  if (startDate > options.endDate) return { status: "no_future_nights", sourceSystem: null, perimeter: null, result: null };
  let sourceSystem = options.referenceSource;
  let perimeter: ExpectedOnTheBooksSummary["perimeter"] = "reference";
  if (!sourceSystem) {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.source_system, (counts.get(r.source_system) ?? 0) + 1);
    sourceSystem = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
    perimeter = "partial_source";
  }
  const own = rows.filter((r) => r.source_system === sourceSystem);
  if (!sourceSystem || own.length === 0) return { status: "no_reservations", sourceSystem: null, perimeter: null, result: null };
  return {
    status: "available",
    sourceSystem,
    perimeter,
    result: computeExpectedOnTheBooks(own, { asOf: options.asOf, startDate, endDate: options.endDate, minExposed: options.minExposed }),
  };
}
