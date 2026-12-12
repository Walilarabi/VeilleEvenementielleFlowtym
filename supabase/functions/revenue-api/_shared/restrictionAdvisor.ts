/**
 * FLOWTYM RMS — propositions de restriction de séjour fondées sur les annulations observées.
 *
 * Question métier (hôtel pilote, export D-EDGE du 11/12/2026) : un profil de réservation
 * s'annule-t-il massivement juste avant l'arrivée (réservations faites pour des demandes de
 * visa, annulées vers J-3), et une condition ciblée sur ce profil serait-elle justifiée ?
 *
 * Méthode (déterministe, sans paramètre caché, sur les seules arrivées déjà passées) :
 * 1. Population « jugée » : réservations dont l'arrivée est passée, faites avant J-`lateWindowDays`
 *    et encore actives à ce moment-là. Issue : annulée pendant les `lateWindowDays` derniers jours
 *    (annulation tardive) ou non.
 * 2. Profils : durée de séjour par tranche (1, 2-3, 4-6, 7, 8+ nuits) et règles « N nuits et plus ».
 * 3. Un profil n'est proposé que s'il compte au moins `minJudged` réservations jugées ET que son
 *    taux d'annulation tardive est significativement supérieur au reste : la borne basse de son
 *    intervalle de Wilson à 95 % dépasse la borne haute de celui du reste (critère volontairement
 *    conservateur, sans correction de tests multiples au-delà de cette exigence).
 * 4. Chaque proposition chiffre aussi son coût : part des séjours honorés qui auraient été touchés,
 *    et nombre de réservations actives à venir concernées.
 *
 * Sortie : des PROPOSITIONS à valider par un humain. Rien n'est envoyé à un PMS ni à un channel
 * manager. Le canal est rapporté pour information seulement : fermer un canal déplace ces
 * réservations vers un autre (constat de l'exploitant, cohérent avec les données de novembre).
 * Documentation : docs/RECOMMENDATION_ENGINE.md §12.
 */

const DAY_MS = 86_400_000;

export interface AdvisorBookingRow {
  reservation_key: string;
  status: string;
  booked_at?: string | null;
  cancelled_at?: string | null;
  arrival_date: string;
  departure_date: string;
  rooms_count?: number | string | null;
  channel?: string | null;
}

export interface AdvisorOptions {
  asOf: string;
  /** Fenêtre « tardive » en jours avant l'arrivée (défaut 4 : annulations de J-4 à J-0). */
  lateWindowDays?: number;
  /** Taille minimale d'un profil jugé (défaut 20). */
  minJudged?: number;
}

export interface RateWithInterval {
  judged: number;
  lateCancelled: number;
  rate: number | null;
  low: number | null;
  high: number | null;
}

export interface ProfileStat extends RateWithInterval {
  profile: string;
  kind: "los_bucket" | "los_at_least" | "channel";
  rest: RateWithInterval;
  significant: boolean;
}

export interface RestrictionProposal {
  id: string;
  status: "proposal";
  requiresHumanValidation: true;
  sentExternally: false;
  profile: string;
  minNights: number;
  maxNights: number | null;
  evidence: {
    judged: number; lateCancelled: number; rate: number; interval: [number, number];
    restRate: number; restInterval: [number, number];
    /** Part des annulations tardives jugées qui tombent dans ce profil. */
    shareOfLateCancellations: number;
    /** Part des séjours honorés (non annulés tard) qui auraient été soumis à la condition. */
    shareOfHonouredStaysAffected: number;
    activeFutureBookingsInProfile: number;
    activeFutureBookings: number;
    judgedArrivalsFrom: string; judgedArrivalsTo: string;
  };
  options: string[];
  risks: string[];
  explanation: string;
}

export interface RestrictionAdvice {
  asOf: string;
  method: "late_cancellation_profile_wilson_v1";
  lateWindowDays: number;
  minJudged: number;
  judgedBookings: number;
  profiles: ProfileStat[];
  proposals: RestrictionProposal[];
  warnings: string[];
}

const ms = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
};
const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const nights = (r: AdvisorBookingRow) => Math.round((dayMs(r.departure_date) - dayMs(r.arrival_date)) / DAY_MS);
const roomsOf = (r: AdvisorBookingRow) => {
  const n = Number(r.rooms_count ?? 1);
  return Number.isFinite(n) && n > 0 ? n : 1;
};
const ACTIVE = new Set(["confirmed", "checked_out"]);
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** Intervalle de Wilson à 95 % d'une proportion. */
export function wilson(successes: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n <= 0) return null;
  const p = successes / n;
  const denom = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / denom;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function rateOf(judged: number, late: number): RateWithInterval {
  const ci = wilson(late, judged);
  return { judged, lateCancelled: late, rate: judged ? late / judged : null, low: ci?.low ?? null, high: ci?.high ?? null };
}

const LOS_BUCKETS: Array<{ label: string; min: number; max: number | null }> = [
  { label: "1 nuit", min: 1, max: 1 },
  { label: "2 à 3 nuits", min: 2, max: 3 },
  { label: "4 à 6 nuits", min: 4, max: 6 },
  { label: "7 nuits", min: 7, max: 7 },
  { label: "8 nuits et plus", min: 8, max: null },
];
const AT_LEAST = [4, 5, 6, 7, 8];

export function adviseStayRestrictions(rows: AdvisorBookingRow[], options: AdvisorOptions): RestrictionAdvice {
  const asOfMs = ms(options.asOf);
  if (asOfMs === null) throw new Error("asOf must be an ISO timestamp");
  const lateWindowDays = options.lateWindowDays ?? 4;
  const minJudged = options.minJudged ?? 20;
  const asOfDay = dayMs(options.asOf.slice(0, 10));

  // Population jugée : arrivée passée, réservation existante et active à J-lateWindow.
  type Judged = { row: AdvisorBookingRow; los: number; late: boolean; rooms: number };
  const judged: Judged[] = [];
  let unknownCancellationDate = 0;
  for (const r of rows) {
    const arrival = dayMs(r.arrival_date);
    const booked = ms(r.booked_at);
    const los = nights(r);
    if (!Number.isFinite(arrival) || booked === null || !(los > 0) || arrival >= asOfDay) continue;
    const cutoff = arrival - lateWindowDays * DAY_MS;
    if (booked > cutoff) continue; // faite pendant la fenêtre tardive : hors population
    const cancelledAt = r.status === "cancelled" ? ms(r.cancelled_at) : null;
    if (r.status === "cancelled" && cancelledAt === null) { unknownCancellationDate++; continue; }
    if (cancelledAt !== null && cancelledAt <= cutoff) continue; // déjà annulée avant la fenêtre
    if (r.status !== "cancelled" && !ACTIVE.has(r.status)) continue; // statut inconnu : exclu
    judged.push({ row: r, los, late: cancelledAt !== null, rooms: roomsOf(r) });
  }

  const count = (list: Judged[]) => list.reduce((s, j) => s + j.rooms, 0);
  const countLate = (list: Judged[]) => list.reduce((s, j) => s + (j.late ? j.rooms : 0), 0);
  const stat = (profile: string, kind: ProfileStat["kind"], inProfile: (j: Judged) => boolean): ProfileStat => {
    const a = judged.filter(inProfile), b = judged.filter((j) => !inProfile(j));
    const mine = rateOf(count(a), countLate(a)), rest = rateOf(count(b), countLate(b));
    const significant = mine.judged >= minJudged && rest.judged >= minJudged &&
      mine.low !== null && rest.high !== null && mine.low > rest.high;
    return { profile, kind, ...mine, rest, significant };
  };

  const profiles: ProfileStat[] = [
    ...LOS_BUCKETS.map((b) => stat(b.label, "los_bucket", (j) => j.los >= b.min && (b.max === null || j.los <= b.max))),
    ...AT_LEAST.map((n) => stat(`${n} nuits et plus`, "los_at_least", (j) => j.los >= n)),
  ];
  const channels = [...new Set(judged.map((j) => (j.row.channel ?? "").trim() || "Canal inconnu"))].sort();
  for (const c of channels) profiles.push(stat(c, "channel", (j) => ((j.row.channel ?? "").trim() || "Canal inconnu") === c));

  // Règle retenue : le plus petit N tel que la règle « N nuits et plus » soit significative et
  // que toutes les tranches de durée commençant à N ou au-delà (assez fournies pour être jugées)
  // le soient aussi. Sinon, les tranches significatives isolées sont proposées telles quelles.
  const bucketStats = profiles.filter((p) => p.kind === "los_bucket");
  const candidates: Array<{ min: number; max: number | null; stat: ProfileStat }> = [];
  const atLeast = AT_LEAST.find((n) => {
    const rule = profiles.find((p) => p.kind === "los_at_least" && p.profile === `${n} nuits et plus`)!;
    // Chaque tranche à partir de N est comparée aux séjours de moins de N nuits (et non au
    // « reste », qui contiendrait les autres tranches longues suspectes).
    const below = rateOf(count(judged.filter((j) => j.los < n)), countLate(judged.filter((j) => j.los < n)));
    // Une tranche à cheval sur N (4 à 6 nuits pour N = 5) n'est prise que pour sa partie ≥ N.
    const above = LOS_BUCKETS.filter((b) => b.max === null || b.max >= n).map((b) => {
      const lo = Math.max(b.min, n);
      const list = judged.filter((j) => j.los >= lo && (b.max === null || j.los <= b.max));
      return rateOf(count(list), countLate(list));
    }).filter((r) => r.judged >= minJudged);
    return rule.significant && above.length > 0 && below.high !== null &&
      above.every((r) => r.low !== null && r.low > below.high!);
  });
  if (atLeast !== undefined) {
    candidates.push({ min: atLeast, max: null, stat: profiles.find((p) => p.profile === `${atLeast} nuits et plus`)! });
  } else {
    LOS_BUCKETS.forEach((b, i) => { if (bucketStats[i].significant) candidates.push({ min: b.min, max: b.max, stat: bucketStats[i] }); });
  }

  const totalLate = countLate(judged);
  const honoured = judged.filter((j) => !j.late);
  const totalHonoured = count(honoured);
  const future = rows.filter((r) => ACTIVE.has(r.status) && dayMs(r.arrival_date) >= asOfDay && (ms(r.booked_at) ?? Infinity) <= asOfMs);
  const judgedDates = judged.map((j) => j.row.arrival_date).sort();

  const proposals: RestrictionProposal[] = candidates.map(({ min, max, stat: s }) => {
    const inRange = (los: number) => los >= min && (max === null || los <= max);
    const caught = countLate(judged.filter((j) => inRange(j.los)));
    const honouredHit = count(honoured.filter((j) => inRange(j.los)));
    const futureHit = future.filter((r) => inRange(nights(r))).length;
    const pct = (v: number) => `${Math.round(v * 100)} %`;
    const label = max === null ? `séjours de ${min} nuits et plus` : min === max ? `séjours de ${min} nuit${min > 1 ? "s" : ""}` : `séjours de ${min} à ${max} nuits`;
    return {
      id: `stay_conditions_los_${min}_${max ?? "plus"}`,
      status: "proposal",
      requiresHumanValidation: true,
      sentExternally: false,
      profile: s.profile,
      minNights: min,
      maxNights: max,
      evidence: {
        judged: s.judged, lateCancelled: s.lateCancelled, rate: round(s.rate!), interval: [round(s.low!), round(s.high!)],
        restRate: round(s.rest.rate!), restInterval: [round(s.rest.low!), round(s.rest.high!)],
        shareOfLateCancellations: totalLate ? round(caught / totalLate) : 0,
        shareOfHonouredStaysAffected: totalHonoured ? round(honouredHit / totalHonoured) : 0,
        activeFutureBookingsInProfile: futureHit,
        activeFutureBookings: future.length,
        judgedArrivalsFrom: judgedDates[0], judgedArrivalsTo: judgedDates[judgedDates.length - 1],
      },
      options: [
        `Conditions renforcées sur les ${label} uniquement : prépaiement non remboursable, ou annulation gratuite limitée à J-14 (tarif dédié ou condition par durée de séjour selon ce que le channel manager permet).`,
        max === null && min > 1
          ? `À défaut, durée maximale de séjour de ${min - 1} nuit${min - 1 > 1 ? "s" : ""} sur les tarifs flexibles, les séjours plus longs restant vendus en tarif non remboursable.`
          : "À défaut, réserver ce profil aux tarifs non remboursables.",
        "Essai limité dans le temps (2 à 4 semaines d'arrivées), puis contrôle : annulations tardives et réservations honorées du profil avant/après.",
      ],
      risks: [
        `${pct(totalHonoured ? honouredHit / totalHonoured : 0)} des séjours honorés de l'échantillon auraient été soumis à la condition : une partie de vrais clients peut renoncer, effet non mesurable avec ces données.`,
        "Les réservations déplacées vers un autre canal ou une autre durée (6 nuits au lieu de 7, par exemple) échapperaient à la règle : à surveiller.",
        "Les conditions et restrictions disponibles dépendent du channel manager et de chaque canal : non vérifié ici.",
      ],
      explanation:
        `Sur ${s.judged} chambre(s) jugée(s) (arrivées du ${judgedDates[0]} au ${judgedDates[judgedDates.length - 1]}), les ${label} ` +
        `s'annulent dans les ${lateWindowDays} derniers jours à ${pct(s.rate!)} (intervalle ${pct(s.low!)} – ${pct(s.high!)}), ` +
        `contre ${pct(s.rest.rate!)} (${pct(s.rest.low!)} – ${pct(s.rest.high!)}) pour les autres séjours. ` +
        `Ce profil concentre ${pct(totalLate ? caught / totalLate : 0)} des annulations tardives. Proposition à valider : rien n'est appliqué ni envoyé.`,
    };
  });

  const warnings: string[] = [];
  if (judged.length === 0) warnings.push("Aucune arrivée passée exploitable : impossible de juger les annulations tardives. Fournir un export incluant les séjours passés.");
  else if (count(judged) < 200) warnings.push(`Échantillon court (${count(judged)} chambres jugées) : les intervalles sont larges et une saison ne représente pas l'année.`);
  if (unknownCancellationDate) warnings.push(`${unknownCancellationDate} annulation(s) sans date ignorée(s).`);
  if (judgedDates.length && (dayMs(judgedDates[judgedDates.length - 1]) - dayMs(judgedDates[0])) / DAY_MS < 30) {
    warnings.push("Arrivées jugées sur moins de 30 jours : le constat peut être propre à une vague ponctuelle.");
  }

  return {
    asOf: options.asOf,
    method: "late_cancellation_profile_wilson_v1",
    lateWindowDays,
    minJudged,
    judgedBookings: judged.length,
    profiles: profiles.map((p) => ({ ...p, rate: p.rate === null ? null : round(p.rate), low: p.low === null ? null : round(p.low), high: p.high === null ? null : round(p.high) })),
    proposals,
    warnings,
  };
}
