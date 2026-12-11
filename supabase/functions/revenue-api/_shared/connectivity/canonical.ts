/**
 * Modèle de données canonique du FLOWTYM Connectivity Hub.
 *
 * Un enregistrement canonique a exactement la forme d'une ligne acceptée par la
 * RPC `ingest_normalized_rows` (migration 20261211170000) : c'est le seul port
 * d'écriture entrant. Tous les adaptateurs (import de fichier, saisie manuelle,
 * API d'intégration v1, n8n, connecteurs PMS en lecture) produisent ces
 * enregistrements et passent par ce port ; aucun n'écrit directement dans les tables.
 *
 * Les contraintes ci-dessous reprennent celles de la base (CHECK) pour refuser
 * une ligne avant écriture avec un message lisible, au lieu d'une erreur SQL qui
 * ferait échouer tout le lot. La spécification OpenAPI est générée à partir de
 * ces descripteurs (scripts/generate-openapi.ts) : ils font foi.
 */

export const CANONICAL_DATASETS = ["reservations", "daily_performance", "competitor_rates", "market_demand", "budget_targets"] as const;
export type CanonicalDataset = typeof CANONICAL_DATASETS[number];

export type CanonicalFieldType = "string" | "date" | "datetime" | "integer" | "number" | "boolean" | "enum" | "currency" | "object";

export interface CanonicalField {
  key: string;
  type: CanonicalFieldType;
  required?: boolean;
  description: string;
  min?: number;
  /** Borne basse exclusive (strictement supérieur). */
  exclusiveMin?: number;
  max?: number;
  exclusiveMax?: number;
  minLength?: number;
  maxLength?: number;
  enumValues?: readonly string[];
}

export interface CanonicalDatasetSchema {
  id: CanonicalDataset;
  description: string;
  fields: CanonicalField[];
  /** Au moins un de ces champs doit être renseigné (non null). */
  requireOneOf?: string[];
}

export const RESERVATION_STATUSES = ["confirmed", "tentative", "cancelled", "no_show", "checked_out"] as const;
export const REVENUE_BASES = ["net_of_tax", "gross", "unknown"] as const;
export const AVAILABILITY_STATUSES = ["available", "sold_out", "closed", "unknown", "not_comparable"] as const;
export const DEMAND_LEVELS = ["tres_faible", "faible", "normale", "elevee", "tres_elevee"] as const;
export const BUDGET_GRANULARITIES = ["day", "month"] as const;

const rawPayload: CanonicalField = {
  key: "raw_payload", type: "object",
  description: "Données d'origine non personnelles, conservées pour l'audit (8 Ko maximum). Toute clé évoquant une donnée personnelle fait rejeter la ligne.",
};

export const CANONICAL_SCHEMAS: Record<CanonicalDataset, CanonicalDatasetSchema> = {
  reservations: {
    id: "reservations",
    description: "Une observation d'une réservation (ou d'une chambre d'une réservation multi-chambres) à la date d'extraction observedAt. L'historique est conservé : l'état courant est la dernière observation.",
    fields: [
      { key: "reservation_key", type: "string", required: true, minLength: 1, maxLength: 200, description: "Clé stable de la ligne dans la source : numéro de réservation + n° de ligne/chambre (ex. « 48213#1 »)." },
      { key: "external_reservation_id", type: "string", required: true, minLength: 1, maxLength: 120, description: "Numéro de réservation dans la source." },
      { key: "channel_reference", type: "string", maxLength: 200, description: "Référence canal (OTA). Seule clé de rapprochement entre un PMS et un channel manager." },
      { key: "status", type: "enum", required: true, enumValues: RESERVATION_STATUSES, description: "Statut normalisé." },
      { key: "booked_at", type: "datetime", description: "Date-heure de création de la réservation." },
      { key: "source_updated_at", type: "datetime", description: "Date-heure de dernière modification dans la source." },
      { key: "cancelled_at", type: "datetime", description: "Date-heure d'annulation ; seulement si status = cancelled." },
      { key: "arrival_date", type: "date", required: true, description: "Date d'arrivée (heure locale de l'hôtel)." },
      { key: "departure_date", type: "date", required: true, description: "Date de départ, strictement après l'arrivée, 365 nuits au plus." },
      { key: "rooms_count", type: "integer", min: 1, max: 500, description: "Nombre de chambres de la ligne (1 par défaut)." },
      { key: "guests_count", type: "integer", min: 1, max: 2000, description: "Nombre de personnes." },
      { key: "room_type_label", type: "string", maxLength: 200, description: "Code ou nom de la typologie dans la source ; rapproché du référentiel de l'hôtel par code puis par nom." },
      { key: "rate_plan_label", type: "string", maxLength: 200, description: "Code ou nom du plan tarifaire dans la source." },
      { key: "channel", type: "string", maxLength: 200, description: "Canal de vente." },
      { key: "segment", type: "string", maxLength: 200, description: "Segment de marché." },
      { key: "room_revenue", type: "number", min: 0, description: "CA hébergement du séjour pour la ligne." },
      { key: "revenue_basis", type: "enum", enumValues: REVENUE_BASES, description: "Base du montant : hors taxes (net_of_tax), TTC (gross) ou inconnue. Seul un CA hors taxes alimente l'ADR." },
      { key: "currency", type: "currency", description: "Devise ISO 4217 (EUR par défaut)." },
      rawPayload,
    ],
  },
  daily_performance: {
    id: "daily_performance",
    description: "Performance journalière au niveau de l'hôtel pour une date de séjour, à la date d'extraction observedAt.",
    requireOneOf: ["total_rooms", "out_of_order_rooms", "rooms_available", "rooms_sold", "room_revenue", "occupancy_pct", "current_bar"],
    fields: [
      { key: "stay_date", type: "date", required: true, description: "Date de séjour (nuitée)." },
      { key: "total_rooms", type: "integer", min: 0, max: 10000, description: "Chambres totales." },
      { key: "out_of_order_rooms", type: "integer", min: 0, max: 10000, description: "Chambres hors service." },
      { key: "rooms_available", type: "integer", min: 0, max: 10000, description: "Chambres restant à vendre." },
      { key: "rooms_sold", type: "integer", min: 0, max: 10000, description: "Chambres vendues (carnet) à observedAt." },
      { key: "room_revenue", type: "number", min: 0, description: "CA hébergement de la nuitée." },
      { key: "adr", type: "number", min: 0, description: "Prix moyen déclaré par la source (contrôle seulement)." },
      { key: "occupancy_pct", type: "number", min: 0, max: 100, description: "Taux d'occupation déclaré (0-100)." },
      { key: "current_bar", type: "number", exclusiveMin: 0, description: "Tarif public affiché." },
      rawPayload,
    ],
  },
  competitor_rates: {
    id: "competitor_rates",
    description: "Tarif observé d'un concurrent pour une date de séjour, à la date d'extraction observedAt.",
    fields: [
      { key: "competitor_name", type: "string", required: true, minLength: 1, maxLength: 200, description: "Nom du concurrent, rapproché du compset déclaré (competitor_hotels)." },
      { key: "stay_date", type: "date", required: true, description: "Date de séjour." },
      { key: "availability_status", type: "enum", required: true, enumValues: AVAILABILITY_STATUSES, description: "available exige un tarif ; les autres statuts n'en portent pas." },
      { key: "rate_amount", type: "number", exclusiveMin: 0, exclusiveMax: 100000, description: "Tarif observé (obligatoire si available)." },
      { key: "room_type_label", type: "string", maxLength: 200, description: "Type de chambre observé." },
      { key: "rate_plan_label", type: "string", maxLength: 200, description: "Conditions / plan observé." },
      { key: "los_nights", type: "integer", min: 1, max: 60, description: "Durée de séjour de la requête." },
      { key: "guests_count", type: "integer", min: 1, max: 20, description: "Nombre d'occupants de la requête." },
      { key: "breakfast_included", type: "boolean", description: "Petit-déjeuner inclus." },
      { key: "refundable", type: "boolean", description: "Tarif remboursable." },
      { key: "channel", type: "string", maxLength: 200, description: "Canal ou point de vente observé." },
      { key: "currency", type: "currency", description: "Devise ISO 4217 (EUR par défaut)." },
      rawPayload,
    ],
  },
  market_demand: {
    id: "market_demand",
    description: "Mesure de la demande du marché pour une date de séjour. Seul l'indice numérique 0-100 est utilisé par le moteur ; un niveau qualitatif n'est jamais converti.",
    requireOneOf: ["demand_index", "demand_level", "market_occupancy_pct"],
    fields: [
      { key: "stay_date", type: "date", required: true, description: "Date de séjour." },
      { key: "demand_index", type: "number", min: 0, max: 100, description: "Indice de demande 0-100." },
      { key: "demand_level", type: "enum", enumValues: DEMAND_LEVELS, description: "Niveau qualitatif." },
      { key: "market_occupancy_pct", type: "number", min: 0, max: 100, description: "Occupation du marché (0-100)." },
      { key: "note", type: "string", maxLength: 500, description: "Commentaire." },
      rawPayload,
    ],
  },
  budget_targets: {
    id: "budget_targets",
    description: "Objectif budgétaire pour un jour ou un mois. Chaque envoi crée une nouvelle version ; la dernière fait foi.",
    requireOneOf: ["rooms_sold_target", "occupancy_target_pct", "adr_target", "room_revenue_target"],
    fields: [
      { key: "granularity", type: "enum", required: true, enumValues: BUDGET_GRANULARITIES, description: "day ou month." },
      { key: "period_start", type: "date", required: true, description: "Jour visé, ou premier jour du mois si granularity = month." },
      { key: "rooms_sold_target", type: "integer", min: 0, max: 1000000, description: "Chambres vendues visées." },
      { key: "occupancy_target_pct", type: "number", min: 0, max: 100, description: "Occupation visée (0-100)." },
      { key: "adr_target", type: "number", exclusiveMin: 0, description: "ADR visé." },
      { key: "room_revenue_target", type: "number", min: 0, description: "CA hébergement visé." },
    ],
  },
};

export type CanonicalValue = string | number | boolean | null | Record<string, unknown>;
export type CanonicalRecord = Record<string, CanonicalValue>;

export interface RecordIssue {
  /** Index de la ligne dans le lot envoyé (0 = première). */
  index: number;
  field?: string;
  code: string;
  message: string;
}

export interface ValidationResult {
  valid: CanonicalRecord[];
  /** Index d'origine de chaque ligne valide (même ordre que valid). */
  validIndexes: number[];
  issues: RecordIssue[];
  rejectedCount: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const RAW_PAYLOAD_MAX_BYTES = 8192;

/**
 * Clés de raw_payload qui évoquent une donnée personnelle. Le RMS n'a pas besoin
 * de l'identité des clients : une ligne qui en transporte est refusée (pas
 * nettoyée en silence), pour que l'émetteur corrige son flux.
 */
const PERSONAL_KEY_PATTERNS = [
  /(^|_)(first|last|full|guest|customer|client|booker)_?name($|_)/, /(^|_)name$/, /(^|_)(nom|prenom)($|_)/,
  /e_?mail|courriel/, /phone|telephone|mobile|(^|_)tel($|_)/, /address|adresse/, /passport|passeport/,
  /birth|naissance/, /card_?number|carte|(^|_)pan($|_)|iban|(^|_)cvv/, /(^|_)guest($|_)|(^|_)booker($|_)|primary_?guest/,
];

function normKey(k: string): string {
  return k.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

/** Chemins des clés personnelles trouvées dans un objet (récursif, 4 niveaux). */
export function findPersonalDataKeys(value: unknown, path = "", depth = 0): string[] {
  if (depth > 4 || value === null || typeof value !== "object") return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const p = path ? `${path}.${k}` : k;
    if (PERSONAL_KEY_PATTERNS.some((re) => re.test(normKey(k)))) out.push(p);
    out.push(...findPersonalDataKeys(v, p, depth + 1));
  }
  return out;
}

function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function checkField(field: CanonicalField, value: unknown): string | null {
  switch (field.type) {
    case "string":
      if (typeof value !== "string") return "doit être une chaîne";
      if (field.minLength !== undefined && value.trim().length < field.minLength) return "ne doit pas être vide";
      if (field.maxLength !== undefined && value.length > field.maxLength) return `dépasse ${field.maxLength} caractères`;
      return null;
    case "date":
      return typeof value === "string" && isValidDate(value) ? null : "doit être une date AAAA-MM-JJ valide";
    case "datetime":
      return typeof value === "string" && DATETIME_RE.test(value) && !Number.isNaN(Date.parse(value))
        ? null : "doit être une date-heure ISO 8601 avec fuseau (ex. 2026-12-11T08:00:00Z)";
    case "integer":
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return "doit être un nombre";
      if (field.type === "integer" && !Number.isInteger(value)) return "doit être un entier";
      if (field.min !== undefined && value < field.min) return `doit être ≥ ${field.min}`;
      if (field.exclusiveMin !== undefined && value <= field.exclusiveMin) return `doit être > ${field.exclusiveMin}`;
      if (field.max !== undefined && value > field.max) return `doit être ≤ ${field.max}`;
      if (field.exclusiveMax !== undefined && value >= field.exclusiveMax) return `doit être < ${field.exclusiveMax}`;
      return null;
    }
    case "boolean":
      return typeof value === "boolean" ? null : "doit être true ou false";
    case "enum":
      return typeof value === "string" && (field.enumValues ?? []).includes(value) ? null : `valeur attendue : ${(field.enumValues ?? []).join(", ")}`;
    case "currency":
      return typeof value === "string" && CURRENCY_RE.test(value) ? null : "doit être un code devise ISO 4217 en majuscules (ex. EUR)";
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value) ? null : "doit être un objet JSON";
  }
}

function nightsBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
}

/** Règles qui portent sur plusieurs champs d'une même ligne (miroir des CHECK de la base). */
function crossFieldIssues(dataset: CanonicalDataset, r: CanonicalRecord): { field?: string; code: string; message: string }[] {
  const out: { field?: string; code: string; message: string }[] = [];
  if (dataset === "reservations") {
    const a = r.arrival_date as string | undefined, d = r.departure_date as string | undefined;
    if (a && d && isValidDate(a) && isValidDate(d)) {
      const n = nightsBetween(a, d);
      if (n <= 0) out.push({ field: "departure_date", code: "departure_not_after_arrival", message: "Le départ doit être après l'arrivée" });
      else if (n > 365) out.push({ field: "departure_date", code: "stay_too_long", message: "Séjour de plus de 365 nuits" });
    }
    if (r.cancelled_at != null && r.status !== "cancelled") {
      out.push({ field: "cancelled_at", code: "cancelled_at_without_cancellation", message: "cancelled_at n'est admis que pour une réservation annulée" });
    }
  }
  if (dataset === "daily_performance") {
    const total = r.total_rooms as number | null | undefined, ooo = r.out_of_order_rooms as number | null | undefined;
    const avail = r.rooms_available as number | null | undefined, sold = r.rooms_sold as number | null | undefined;
    if (typeof total === "number" && typeof ooo === "number" && ooo > total) out.push({ field: "out_of_order_rooms", code: "ooo_above_total", message: "Hors service supérieur au total" });
    if (typeof total === "number" && typeof avail === "number") {
      const sellable = total - (typeof ooo === "number" ? ooo : 0);
      if (avail > sellable) out.push({ field: "rooms_available", code: "available_above_sellable", message: "Chambres restantes supérieures aux vendables" });
    }
    if (typeof sold === "number" && sold === 0 && typeof r.room_revenue === "number" && r.room_revenue > 0) {
      out.push({ field: "room_revenue", code: "revenue_without_sale", message: "CA sans chambre vendue" });
    }
  }
  if (dataset === "competitor_rates") {
    const st = r.availability_status, amount = r.rate_amount;
    if (st === "available" && (amount === null || amount === undefined)) out.push({ field: "rate_amount", code: "available_without_rate", message: "Un tarif disponible doit avoir un montant" });
    if (st !== "available" && amount !== null && amount !== undefined) out.push({ field: "rate_amount", code: "rate_with_unavailable_status", message: `Un tarif ne peut pas accompagner le statut ${String(st)}` });
  }
  if (dataset === "budget_targets") {
    if (r.granularity === "month" && typeof r.period_start === "string" && !r.period_start.endsWith("-01")) {
      out.push({ field: "period_start", code: "month_not_first_day", message: "Un objectif mensuel commence le 1er du mois" });
    }
  }
  return out;
}

/**
 * Valide un lot d'enregistrements canoniques. Une ligne invalide est rejetée
 * entière, avec toutes ses anomalies ; les lignes valides sont renvoyées telles
 * quelles (aucune conversion implicite : « 12 » n'est pas 12).
 * Les doublons exacts d'une même clé naturelle dans le lot sont rejetés.
 */
export function validateCanonicalBatch(dataset: CanonicalDataset, records: unknown[]): ValidationResult {
  const schema = CANONICAL_SCHEMAS[dataset];
  const known = new Map(schema.fields.map((f) => [f.key, f]));
  const valid: CanonicalRecord[] = [];
  const validIndexes: number[] = [];
  const issues: RecordIssue[] = [];
  const seen = new Map<string, number>();
  let rejectedCount = 0;

  records.forEach((raw, index) => {
    const own: RecordIssue[] = [];
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      issues.push({ index, code: "not_an_object", message: "La ligne doit être un objet JSON" });
      rejectedCount++;
      return;
    }
    const rec = raw as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (!known.has(key)) own.push({ index, field: key, code: "unknown_field", message: `Champ inconnu pour ${dataset}` });
    }
    for (const field of schema.fields) {
      const v = rec[field.key];
      if (v === undefined || v === null) {
        if (field.required) own.push({ index, field: field.key, code: "required", message: "Champ obligatoire" });
        continue;
      }
      const problem = checkField(field, v);
      if (problem) own.push({ index, field: field.key, code: "invalid_value", message: `${field.key} ${problem}` });
    }
    if (schema.requireOneOf && schema.requireOneOf.every((k) => rec[k] === undefined || rec[k] === null)) {
      own.push({ index, code: "no_measure", message: `Au moins un champ parmi ${schema.requireOneOf.join(", ")} est requis` });
    }
    if (rec.raw_payload !== undefined && rec.raw_payload !== null && typeof rec.raw_payload === "object") {
      const personal = findPersonalDataKeys(rec.raw_payload);
      if (personal.length) own.push({ index, field: "raw_payload", code: "personal_data", message: `Données personnelles interdites dans raw_payload : ${personal.slice(0, 5).join(", ")}` });
      if (new TextEncoder().encode(JSON.stringify(rec.raw_payload)).length > RAW_PAYLOAD_MAX_BYTES) {
        own.push({ index, field: "raw_payload", code: "raw_payload_too_large", message: "raw_payload dépasse 8 Ko" });
      }
    }
    if (!own.length) {
      for (const x of crossFieldIssues(dataset, rec as CanonicalRecord)) own.push({ index, ...x });
    }
    if (!own.length) {
      const key = naturalKey(dataset, rec as CanonicalRecord);
      const first = seen.get(key);
      if (first !== undefined) own.push({ index, code: "duplicate_in_batch", message: `Même clé que la ligne ${first}` });
      else seen.set(key, index);
    }
    if (own.length) { issues.push(...own); rejectedCount++; return; }
    valid.push(rec as CanonicalRecord);
    validIndexes.push(index);
  });
  return { valid, validIndexes, issues, rejectedCount };
}

/** Clé naturelle d'un enregistrement (mêmes clés d'unicité que la base). */
export function naturalKey(dataset: CanonicalDataset, r: CanonicalRecord): string {
  const s = (v: CanonicalValue | undefined) => (v === null || v === undefined ? "" : typeof v === "string" ? v.toLowerCase() : String(v));
  switch (dataset) {
    case "reservations": return s(r.reservation_key);
    case "daily_performance": return s(r.stay_date);
    case "competitor_rates": return [r.competitor_name, r.stay_date, r.room_type_label, r.rate_plan_label, r.los_nights, r.guests_count, r.channel].map(s).join("|");
    case "market_demand": return s(r.stay_date);
    case "budget_targets": return `${s(r.granularity)}|${s(r.period_start)}`;
  }
}

/** JSON à clés triées : deux lots de même contenu donnent la même chaîne. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/**
 * Empreinte d'un lot, indépendante de l'ordre des lignes et de l'ordre des clés.
 * Sert à la fois à l'idempotence (même contenu = même import) et à détecter la
 * réutilisation d'une clé d'idempotence pour un contenu différent.
 */
export async function batchFingerprint(dataset: CanonicalDataset, sourceSystem: string, observedAt: string, records: CanonicalRecord[]): Promise<string> {
  const body = records.map((r) => stableStringify(r)).sort().join("\n");
  const text = `${dataset}\n${sourceSystem}\n${new Date(observedAt).toISOString()}\n${body}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
