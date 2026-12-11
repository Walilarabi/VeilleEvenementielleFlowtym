/**
 * Analyse des valeurs de cellules (dates, nombres, booléens, listes) pour l'import de fichiers
 * et la saisie manuelle. Règle centrale : une valeur vide ou illisible renvoie `null` avec un
 * motif, jamais 0. Aucune fonction de ce module ne devine silencieusement.
 */

export type DateOrder = "auto" | "dmy" | "mdy" | "ymd";
export type DecimalSeparator = "auto" | "," | ".";

export interface ParseOptions {
  dateOrder: DateOrder;
  decimalSeparator: DecimalSeparator;
}

export const DEFAULT_PARSE_OPTIONS: ParseOptions = { dateOrder: "auto", decimalSeparator: "auto" };

export type Parsed<T> = { ok: true; value: T } | { ok: false; empty: boolean; reason: string };

const ok = <T,>(value: T): Parsed<T> => ({ ok: true, value });
const empty = <T,>(): Parsed<T> => ({ ok: false, empty: true, reason: "vide" });
const fail = <T,>(reason: string): Parsed<T> => ({ ok: false, empty: false, reason });

export function normalizeToken(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’']/g, " ")
    .replace(/[^a-z0-9%€]+/g, " ")
    .trim();
}

export function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

function pad(n: number, size = 2): string {
  return String(n).padStart(size, "0");
}

function isValidYmd(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const MONTHS: Record<string, number> = {
  janvier: 1, janv: 1, jan: 1, january: 1,
  fevrier: 2, fevr: 2, fev: 2, feb: 2, february: 2,
  mars: 3, mar: 3, march: 3,
  avril: 4, avr: 4, apr: 4, april: 4,
  mai: 5, may: 5,
  juin: 6, jun: 6, june: 6,
  juillet: 7, juil: 7, jul: 7, july: 7,
  aout: 8, aou: 8, aug: 8, august: 8,
  septembre: 9, sept: 9, sep: 9, september: 9,
  octobre: 10, oct: 10, october: 10,
  novembre: 11, nov: 11, november: 11,
  decembre: 12, dec: 12, december: 12,
};

/** Numéro de série Excel (système 1900) vers date ISO. */
export function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return null;
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/**
 * Date de séjour / d'arrivée (sans heure). Formats : ISO, JJ/MM/AAAA (ou MM/JJ selon l'option),
 * « 12 déc. 2026 », numéro de série Excel, objet Date (lu par SheetJS).
 */
export function parseDateValue(value: unknown, options: ParseOptions = DEFAULT_PARSE_OPTIONS): Parsed<string> {
  if (isBlank(value)) return empty();
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return fail("date invalide");
    // SheetJS renvoie minuit local ; on lit la date civile locale pour ne pas décaler d'un jour.
    return ok(`${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`);
  }
  if (typeof value === "number") {
    const iso = excelSerialToIso(value);
    return iso ? ok(iso) : fail(`nombre ${value} non reconnu comme date`);
  }
  const raw = String(value).trim();
  let m = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return isValidYmd(y, mo, d) ? ok(`${y}-${pad(mo)}-${pad(d)}`) : fail(`date impossible « ${raw} »`);
  }
  m = raw.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:\s.*)?$/);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    let y = Number(m[3]);
    if (m[3].length === 2) y += 2000;
    let order = options.dateOrder;
    if (order === "auto" || order === "ymd") {
      if (a > 12 && b <= 12) order = "dmy";
      else if (b > 12 && a <= 12) order = "mdy";
      else order = "dmy"; // convention française par défaut ; signalée comme ambiguïté par l'analyse de colonne
    }
    const [d, mo] = order === "mdy" ? [b, a] : [a, b];
    return isValidYmd(y, mo, d) ? ok(`${y}-${pad(mo)}-${pad(d)}`) : fail(`date impossible « ${raw} »`);
  }
  const n = normalizeToken(raw);
  m = n.match(/^(?:[a-z]+ )?(\d{1,2}) ([a-z]+) (\d{4})$/);
  if (m && MONTHS[m[2]]) {
    const [d, mo, y] = [Number(m[1]), MONTHS[m[2]], Number(m[3])];
    return isValidYmd(y, mo, d) ? ok(`${y}-${pad(mo)}-${pad(d)}`) : fail(`date impossible « ${raw} »`);
  }
  if (/^\d{5}(\.\d+)?$/.test(raw)) {
    const iso = excelSerialToIso(Number(raw));
    if (iso) return ok(iso);
  }
  return fail(`format de date non reconnu « ${raw} »`);
}

/** Horodatage (date de réservation, d'annulation…). Sans heure : midi UTC n'est PAS inventé, on garde minuit UTC. */
export function parseDateTimeValue(value: unknown, options: ParseOptions = DEFAULT_PARSE_OPTIONS): Parsed<string> {
  if (isBlank(value)) return empty();
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? ok(value.toISOString()) : fail("date invalide");
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 20000 || value > 80000) return fail(`nombre ${value} non reconnu comme date`);
    return ok(new Date(Math.round((value - 25569) * 86400 * 1000)).toISOString());
  }
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    const dt = new Date(raw);
    return Number.isFinite(dt.getTime()) ? ok(dt.toISOString()) : fail(`horodatage invalide « ${raw} »`);
  }
  const withTime = raw.match(/^(.*?)[\sT]+(\d{1,2})[:h](\d{2})(?::(\d{2}))?$/);
  const datePart = withTime ? withTime[1] : raw;
  const date = parseDateValue(datePart, options);
  if (!date.ok) return date;
  const [h, mi, s] = withTime ? [Number(withTime[2]), Number(withTime[3]), Number(withTime[4] ?? 0)] : [0, 0, 0];
  if (h > 23 || mi > 59 || s > 59) return fail(`heure invalide « ${raw} »`);
  // Les exports hôteliers français n'indiquent presque jamais le fuseau : l'heure est lue comme UTC
  // et le doute est documenté (docs/MANUAL_DATA_INGESTION.md). La date civile, elle, est exacte.
  return ok(`${date.value}T${pad(h)}:${pad(mi)}:${pad(s)}.000Z`);
}

/**
 * Nombre au format français ou anglais : « 1 234,56 € », « 1,234.56 », « 12% ».
 * En mode auto, une virgule seule suivie de 1 ou 2 chiffres est décimale ; suivie de 3 chiffres,
 * c'est ambigu et la valeur est refusée plutôt que devinée.
 */
export function parseNumberValue(value: unknown, options: ParseOptions = DEFAULT_PARSE_OPTIONS): Parsed<number> {
  if (isBlank(value)) return empty();
  if (typeof value === "number") return Number.isFinite(value) ? ok(value) : fail("nombre invalide");
  if (typeof value === "boolean") return fail("booléen à la place d'un nombre");
  let raw = String(value).trim().replace(/[\s  ]/g, "").replace(/(€|eur|euros?|%)$/i, "").replace(/^(€)/, "");
  if (raw === "" || raw === "-") return empty();
  const negative = /^\(.*\)$/.test(raw);
  if (negative) raw = raw.slice(1, -1);
  const hasComma = raw.includes(","), hasDot = raw.includes(".");
  let sep = options.decimalSeparator;
  if (sep === "auto") {
    if (hasComma && hasDot) sep = raw.lastIndexOf(",") > raw.lastIndexOf(".") ? "," : ".";
    else if (hasComma) {
      if (/^-?\d{1,3}(,\d{3})+$/.test(raw)) return fail(`séparateur ambigu « ${String(value)} » (précisez le séparateur décimal)`);
      sep = ",";
    } else sep = ".";
  }
  const cleaned = sep === "," ? raw.replace(/\./g, "").replace(",", ".") : raw.replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return fail(`nombre illisible « ${String(value)} »`);
  const n = Number(cleaned);
  return Number.isFinite(n) ? ok(negative ? -n : n) : fail(`nombre illisible « ${String(value)} »`);
}

export function parseIntegerValue(value: unknown, options: ParseOptions = DEFAULT_PARSE_OPTIONS): Parsed<number> {
  const n = parseNumberValue(value, options);
  if (!n.ok) return n;
  return Number.isInteger(n.value) ? n : fail(`entier attendu, reçu ${n.value}`);
}

/** Pourcentage : « 85 », « 85 % », « 85,5 » ou 0,855 (si la colonne entière est en fraction, voir scaleFractions). */
export function parsePercentValue(value: unknown, options: ParseOptions = DEFAULT_PARSE_OPTIONS): Parsed<number> {
  return parseNumberValue(value, options);
}

export function parseBooleanValue(value: unknown): Parsed<boolean> {
  if (isBlank(value)) return empty();
  if (typeof value === "boolean") return ok(value);
  const t = normalizeToken(value);
  if (["oui", "o", "yes", "y", "true", "vrai", "1", "x", "inclus", "included"].includes(t)) return ok(true);
  if (["non", "n", "no", "false", "faux", "0", "exclu", "not included"].includes(t)) return ok(false);
  return fail(`oui/non attendu, reçu « ${String(value)} »`);
}

export function parseEnumValue<T extends string>(value: unknown, synonyms: Record<T, string[]>): Parsed<T> {
  if (isBlank(value)) return empty();
  const t = normalizeToken(value);
  for (const [canonical, words] of Object.entries(synonyms) as [T, string[]][]) {
    if (normalizeToken(canonical) === t || words.some((w) => normalizeToken(w) === t)) return ok(canonical);
  }
  for (const [canonical, words] of Object.entries(synonyms) as [T, string[]][]) {
    if (words.some((w) => { const nw = normalizeToken(w); return nw.length >= 4 && t.includes(nw); })) return ok(canonical);
  }
  return fail(`valeur « ${String(value)} » non reconnue`);
}

/** Mois budgétaire : « 2027-06 », « 06/2027 », « juin 2027 », ou une date (le 1er du mois). */
export function parseMonthValue(value: unknown, options: ParseOptions = DEFAULT_PARSE_OPTIONS): Parsed<string> {
  if (isBlank(value)) return empty();
  const raw = String(value instanceof Date ? "" : value).trim();
  let m = raw.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return ok(`${m[1]}-${pad(Number(m[2]))}-01`);
  m = raw.match(/^(\d{1,2})[-/.](\d{4})$/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return ok(`${m[2]}-${pad(Number(m[1]))}-01`);
  const n = normalizeToken(raw);
  m = n.match(/^([a-z]+) (\d{4})$/);
  if (m && MONTHS[m[1]]) return ok(`${m[2]}-${pad(MONTHS[m[1]])}-01`);
  return fail(`mois non reconnu « ${String(value)} »`);
}

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function daysBetweenIso(fromIso: string, toIso: string): number {
  const [a, b] = [fromIso, toIso].map((iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); });
  return Math.round((b - a) / 86400000);
}
