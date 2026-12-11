/**
 * Validation d'une proposition d'événement (fonction pure, testée).
 *
 * Chaîne de la veille événementielle (docs/EVENT_INTELLIGENCE.md) :
 *   1. proposition sourcée (saisie RM, import ou n8n) → `event_suggestions` (en attente) ;
 *   2. publication au catalogue partagé par un super-administrateur (RPC `publish_event_suggestion`) ;
 *   3. score d'impact propre à l'hôtel (`events/score`) → impact « à valider » ;
 *   4. validation humaine de l'impact → seul un impact validé entre dans le moteur.
 *
 * Règles de preuve :
 * - au moins une source https nommée, datée (vérifiée à une date passée), typée ;
 * - une réponse de modèle génératif (Gemini, ChatGPT, Perplexity…) n'est pas une source :
 *   le lien doit pointer vers la page de l'organisateur, du lieu, de la billetterie, d'un agenda
 *   institutionnel ou de la presse ;
 * - statut « confirmé » seulement avec une source de l'organisateur ou du lieu ; la presse seule
 *   plafonne à « probable » ;
 * - les fiabilités par type de source sont un barème documenté (EVIDENCE_TYPE_TRUST), pas une mesure.
 */

export const EVENT_CATEGORIES = ["salons_foires", "congres_medical", "concerts_spectacles", "sport", "festivals", "mode_luxe", "corporate_sommet", "culturel", "autre"] as const;
export const SUGGESTED_STATUSES = ["confirmed", "probable", "estime", "announced_pending"] as const;
export const EVIDENCE_TYPES = ["official_organizer", "venue_calendar", "city_agenda", "ticketing", "press"] as const;
export const VENUE_TYPES = ["parc_expositions", "arena", "stade", "centre_congres", "theatre", "espace_public", "autre"] as const;
export const RECURRENCES = ["annual", "biennial", "triennial", "one_time"] as const;

/** Barème de fiabilité par type de source (convention FLOWTYM, révisable ; ce n'est pas une mesure). */
export const EVIDENCE_TYPE_TRUST: Record<(typeof EVIDENCE_TYPES)[number], number> = {
  official_organizer: 90, venue_calendar: 85, city_agenda: 75, ticketing: 70, press: 60,
};

/** Domaines d'assistants génératifs : un lien vers une conversation n'est jamais une preuve. */
const GENERATIVE_AI_HOSTS = ["gemini.google.com", "bard.google.com", "aistudio.google.com", "chat.openai.com", "chatgpt.com", "perplexity.ai", "www.perplexity.ai", "claude.ai", "copilot.microsoft.com", "poe.com", "you.com", "chat.mistral.ai"];

export interface SuggestedEvidence {
  source_name: string; source_url: string; evidence_type: (typeof EVIDENCE_TYPES)[number];
  verified_at: string; excerpt: string | null; trust_score: number;
}

export interface SuggestedVenue {
  venue_id: string | null;
  name: string | null; venue_type: (typeof VENUE_TYPES)[number] | null;
  latitude: number | null; longitude: number | null;
  address: string | null; capacity: number | null; official_website: string | null;
}

export interface ValidEventSuggestion {
  title: string; subtitle: string | null; category: (typeof EVENT_CATEGORIES)[number];
  city: string; country_code: string;
  start_date: string; end_date: string; dates_confirmed: boolean;
  status: (typeof SUGGESTED_STATUSES)[number];
  expected_attendance: number | null; international_ratio_pct: number | null;
  recurrence_frequency: (typeof RECURRENCES)[number] | null; official_url: string | null;
  venue: SuggestedVenue;
  evidence: SuggestedEvidence[];
  origin: "manual" | "import" | "n8n";
  /** Déclaré par l'émetteur : la proposition a été repérée avec un assistant génératif (les preuves restent obligatoires). */
  discovered_with_ai: boolean;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length && t.length <= max ? t : null;
}
function optNum(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
function isValidDate(d: unknown): d is string {
  return typeof d === "string" && ISO_DATE.test(d) && !Number.isNaN(Date.parse(d + "T00:00:00Z")) && new Date(d + "T00:00:00Z").toISOString().slice(0, 10) === d;
}
function httpsUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" && u.hostname.includes(".") ? u.toString() : null;
  } catch { return null; }
}
export function isGenerativeAiUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return GENERATIVE_AI_HOSTS.some((h) => host === h || host.endsWith("." + h));
  } catch { return false; }
}

/** « France », « FR », « fr » → « FR » ; inconnu → null. */
export function normalizeCountry(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v.length === 2) return v.toUpperCase();
  const names: Record<string, string> = { france: "FR", belgique: "BE", belgium: "BE", luxembourg: "LU", suisse: "CH", switzerland: "CH", espagne: "ES", spain: "ES", italie: "IT", italy: "IT", allemagne: "DE", germany: "DE", "royaume-uni": "GB", "united kingdom": "GB", "pays-bas": "NL", netherlands: "NL" };
  return names[v] ?? null;
}

export function normalizeEventTitle(title: string): string {
  return title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function validateEventSuggestion(raw: unknown, nowIso: string): { ok: true; value: ValidEventSuggestion } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const title = text(b.title, 200);
  if (!title) errors.push("title : 1 à 200 caractères");
  const category = EVENT_CATEGORIES.includes(b.category as never) ? b.category as ValidEventSuggestion["category"] : null;
  if (!category) errors.push(`category : ${EVENT_CATEGORIES.join(", ")} (les vacances scolaires viennent du calendrier officiel, pas d'une proposition)`);
  const city = text(b.city, 120);
  if (!city) errors.push("city obligatoire");
  const country = normalizeCountry(typeof b.country_code === "string" ? b.country_code : null);
  if (!country) errors.push("country_code : code pays à 2 lettres");
  const start = isValidDate(b.start_date) ? b.start_date : null;
  const end = isValidDate(b.end_date) ? b.end_date : null;
  if (!start || !end) errors.push("start_date et end_date : AAAA-MM-JJ");
  else if (end < start) errors.push("end_date antérieure à start_date");
  else if ((Date.parse(end) - Date.parse(start)) / 86400000 > 60) errors.push("durée supérieure à 60 jours : découper en occurrences");
  const status = SUGGESTED_STATUSES.includes(b.status as never) ? b.status as ValidEventSuggestion["status"] : null;
  if (!status) errors.push(`status : ${SUGGESTED_STATUSES.join(", ")}`);
  if (b.dates_confirmed != null && typeof b.dates_confirmed !== "boolean") errors.push("dates_confirmed : true ou false");
  const attendance = optNum(b.expected_attendance);
  if (attendance === undefined || (attendance !== null && (!Number.isInteger(attendance) || attendance < 0 || attendance > 5_000_000))) errors.push("expected_attendance : entier positif ou vide (jamais estimé par défaut)");
  const intl = optNum(b.international_ratio_pct);
  if (intl === undefined || (intl !== null && (intl < 0 || intl > 100))) errors.push("international_ratio_pct : 0 à 100 ou vide");
  const recurrence = b.recurrence_frequency == null || b.recurrence_frequency === "" ? null
    : RECURRENCES.includes(b.recurrence_frequency as never) ? b.recurrence_frequency as ValidEventSuggestion["recurrence_frequency"] : undefined;
  if (recurrence === undefined) errors.push(`recurrence_frequency : ${RECURRENCES.join(", ")} ou vide`);
  const officialUrl = b.official_url == null || b.official_url === "" ? null : httpsUrl(b.official_url);
  if (b.official_url && !officialUrl) errors.push("official_url : lien https");
  if (officialUrl && isGenerativeAiUrl(officialUrl)) errors.push("official_url : un lien d'assistant génératif n'est pas un site officiel");

  // Lieu : existant (venue_id) ou nouveau avec coordonnées (la proximité n'est jamais devinée).
  const v = (b.venue && typeof b.venue === "object" ? b.venue : {}) as Record<string, unknown>;
  let venue: SuggestedVenue | null = null;
  if (typeof v.venue_id === "string" && UUID.test(v.venue_id)) {
    venue = { venue_id: v.venue_id, name: null, venue_type: null, latitude: null, longitude: null, address: null, capacity: null, official_website: null };
  } else {
    const name = text(v.name, 200);
    const type = VENUE_TYPES.includes(v.venue_type as never) ? v.venue_type as SuggestedVenue["venue_type"] : null;
    const lat = optNum(v.latitude), lng = optNum(v.longitude), cap = optNum(v.capacity);
    const site = v.official_website == null || v.official_website === "" ? null : httpsUrl(v.official_website);
    if (!name) errors.push("venue.name obligatoire (ou venue.venue_id d'un lieu existant)");
    if (!type) errors.push(`venue.venue_type : ${VENUE_TYPES.join(", ")}`);
    if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) errors.push("venue.latitude et venue.longitude obligatoires : sans coordonnées, la distance à l'hôtel serait inventée");
    if (cap === undefined || (cap !== null && (!Number.isInteger(cap) || cap < 0))) errors.push("venue.capacity : entier positif ou vide");
    if (name && type && lat != null && lng != null && cap !== undefined) {
      venue = { venue_id: null, name, venue_type: type, latitude: lat, longitude: lng, address: text(v.address, 300), capacity: cap ?? null, official_website: site };
    }
  }

  // Preuves.
  const evidence: SuggestedEvidence[] = [];
  const rawEvidence = Array.isArray(b.evidence) ? b.evidence : [];
  if (rawEvidence.length === 0) errors.push("evidence : au moins une source (nom, lien https, type, date de vérification)");
  if (rawEvidence.length > 10) errors.push("evidence : 10 sources au maximum");
  const nowMs = Date.parse(nowIso);
  rawEvidence.slice(0, 10).forEach((item, i) => {
    const e = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const name = text(e.source_name, 200);
    const url = httpsUrl(e.source_url);
    const type = EVIDENCE_TYPES.includes(e.evidence_type as never) ? e.evidence_type as SuggestedEvidence["evidence_type"] : null;
    const verifiedMs = typeof e.verified_at === "string" ? Date.parse(e.verified_at) : NaN;
    if (!name) errors.push(`evidence[${i}].source_name obligatoire`);
    if (!url) errors.push(`evidence[${i}].source_url : lien https`);
    else if (isGenerativeAiUrl(url)) errors.push(`evidence[${i}].source_url : une réponse d'assistant génératif n'est pas une source ; citer la page de l'organisateur, du lieu, de la billetterie ou de la presse`);
    if (!type) errors.push(`evidence[${i}].evidence_type : ${EVIDENCE_TYPES.join(", ")}`);
    if (!Number.isFinite(verifiedMs)) errors.push(`evidence[${i}].verified_at : date de vérification ISO`);
    else if (verifiedMs > nowMs + 5 * 60_000) errors.push(`evidence[${i}].verified_at dans le futur`);
    if (name && url && type && Number.isFinite(verifiedMs) && verifiedMs <= nowMs + 5 * 60_000 && !isGenerativeAiUrl(url)) {
      evidence.push({ source_name: name, source_url: url, evidence_type: type, verified_at: new Date(verifiedMs).toISOString(), excerpt: text(e.excerpt, 1000), trust_score: EVIDENCE_TYPE_TRUST[type] });
    }
  });
  if (status === "confirmed" && evidence.length && !evidence.some((e) => e.evidence_type === "official_organizer" || e.evidence_type === "venue_calendar")) {
    errors.push("status « confirmed » exige une source de l'organisateur ou du lieu ; avec la presse, la billetterie ou un agenda seuls, choisir « probable »");
  }
  const origin = b.origin === "import" || b.origin === "n8n" ? b.origin : "manual";
  if (b.discovered_with_ai != null && typeof b.discovered_with_ai !== "boolean") errors.push("discovered_with_ai : true ou false");

  if (errors.length || !title || !category || !city || !country || !start || !end || !status || !venue || attendance === undefined || intl === undefined || recurrence === undefined) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: {
      title, subtitle: text(b.subtitle, 200), category, city, country_code: country,
      start_date: start, end_date: end, dates_confirmed: b.dates_confirmed !== false, status,
      expected_attendance: attendance, international_ratio_pct: intl, recurrence_frequency: recurrence, official_url: officialUrl,
      venue, evidence, origin, discovered_with_ai: b.discovered_with_ai === true,
    },
  };
}
