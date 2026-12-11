/**
 * Détection automatique du mapping colonnes → champs, et rapprochement avec les modèles
 * d'import enregistrés. La détection combine l'intitulé (synonymes, similarité) et le contenu
 * des premières lignes (une colonne « Arrivée » qui ne contient pas de dates est rejetée).
 */
import { DATASETS, PERSONAL_DATA_HEADER_PATTERNS, type DatasetId, type FieldDefinition } from "./datasets";
import {
  DEFAULT_PARSE_OPTIONS, isBlank, normalizeToken, parseBooleanValue, parseDateTimeValue, parseDateValue,
  parseEnumValue, parseMonthValue, parseNumberValue, type ParseOptions,
} from "./valueParsers";

/** champ → index de colonne (null = non mappé). */
export type ColumnMapping = Record<string, number | null>;

export interface FieldSuggestion {
  field: string;
  column: number | null;
  /** 0 à 1 : 1 = intitulé exact et contenu conforme. */
  confidence: number;
  reason: string;
}

export interface MappingSuggestion {
  mapping: ColumnMapping;
  suggestions: FieldSuggestion[];
  /** Colonnes ignorées (non mappées) ; elles ne seront pas stockées. */
  unmappedColumns: number[];
  /** Colonnes ressemblant à des données personnelles : jamais stockées. */
  personalDataColumns: number[];
  /** Score moyen des champs obligatoires, pour choisir automatiquement le jeu de données. */
  score: number;
}

function bigrams(s: string): string[] {
  const t = ` ${s} `;
  const out: string[] = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  const counts = new Map<string, number>();
  for (const x of A) counts.set(x, (counts.get(x) ?? 0) + 1);
  let inter = 0;
  for (const x of B) { const c = counts.get(x) ?? 0; if (c > 0) { inter++; counts.set(x, c - 1); } }
  return (2 * inter) / (A.length + B.length);
}

/** Score d'un intitulé de colonne pour un champ, de 0 à 1. */
export function headerScore(header: string, field: FieldDefinition): number {
  const h = normalizeToken(header);
  if (!h) return 0;
  let best = 0;
  for (const syn of [field.label, field.key.replace(/_/g, " "), ...field.synonyms]) {
    const s = normalizeToken(syn);
    if (!s) continue;
    if (h === s) return 1;
    const hTokens = h.split(" "), sTokens = s.split(" ");
    // Intitulé contenant tous les mots du synonyme (« Date d'arrivée prévue » ⊃ « date arrivee »).
    if (sTokens.length >= 1 && sTokens.every((t) => hTokens.includes(t)) && s.length >= 3) best = Math.max(best, 0.85 - 0.05 * Math.max(0, hTokens.length - sTokens.length));
    best = Math.max(best, similarity(h, s) * 0.9);
  }
  return Math.max(0, Math.min(1, best));
}

/** Part des valeurs non vides de l'échantillon qui ont le type attendu par le champ. */
export function contentScore(values: unknown[], field: FieldDefinition, options: ParseOptions = DEFAULT_PARSE_OPTIONS): number {
  const sample = values.filter((v) => !isBlank(v)).slice(0, 50);
  if (sample.length === 0) return 0.5; // colonne vide : neutre
  const okCount = sample.filter((v) => {
    switch (field.type) {
      case "date": return parseDateValue(v, options).ok;
      case "datetime": return parseDateTimeValue(v, options).ok;
      case "month_or_date": return parseMonthValue(v, options).ok || parseDateValue(v, options).ok;
      case "integer": case "number": case "money": case "percent": {
        const n = parseNumberValue(v, options);
        if (n.ok) return true;
        // Un tarif concurrent peut contenir « Complet » : accepté pour ce champ.
        return field.key === "rate_amount" && parseEnumValue(v, { sold_out: ["complet", "sold out", "épuisé", "epuise"], closed: ["fermé", "closed"] }).ok;
      }
      case "boolean": return parseBooleanValue(v).ok;
      case "enum": return field.enumValues ? parseEnumValue(v, field.enumValues).ok : true;
      default: return true;
    }
  }).length;
  return okCount / sample.length;
}

/** Part des lignes (200 premières) où la colonne est renseignée. */
export function fillRate(rows: unknown[][], column: number): number {
  const sample = rows.slice(0, 200);
  if (sample.length === 0) return 0;
  return sample.filter((r) => !isBlank(r[column])).length / sample.length;
}

export function isPersonalDataHeader(header: string): boolean {
  const h = normalizeToken(header);
  const tokens = h.split(" ");
  return PERSONAL_DATA_HEADER_PATTERNS.some((p) => (p.includes(" ") ? h.includes(p) : tokens.includes(p)))
    // « Nom de l'hôtel » (tarifs concurrents) ou « Type de chambre » ne sont pas personnels.
    && !/(hotel|chambre|room|tarif|plan|canal|channel|concurrent|competitor|etablissement|property)/.test(h);
}

export function suggestMapping(
  headers: string[],
  rows: unknown[][],
  dataset: DatasetId,
  options: ParseOptions = DEFAULT_PARSE_OPTIONS,
): MappingSuggestion {
  const def = DATASETS[dataset];
  const personalDataColumns = headers.map((h, i) => (isPersonalDataHeader(h) ? i : -1)).filter((i) => i >= 0);
  const candidates: { field: FieldDefinition; column: number; score: number; reason: string }[] = [];
  headers.forEach((header, column) => {
    if (personalDataColumns.includes(column)) return;
    const values = rows.slice(0, 50).map((r) => r[column]);
    for (const field of def.fields) {
      const hs = headerScore(header, field);
      if (hs < 0.55) continue;
      const cs = contentScore(values, field, options);
      if (cs < 0.6) continue;
      let score = hs * 0.75 + cs * 0.25;
      // Un champ obligatoire doit être renseigné sur presque toutes les lignes : une colonne
      // remplie sur 3 % des lignes (« Moteur de réservation » dans l'export D-EDGE réel) ne peut
      // pas porter le numéro de réservation, même si son intitulé ressemble.
      // Idem pour la ligne de réservation, qui entre dans la clé naturelle, sauf intitulé exact
      // (« Ligne / chambre » du modèle FLOWTYM) : vide sur les réservations d'une seule chambre,
      // cette colonne est par nature peu remplie.
      if (field.required || (field.key === "line_ref" && hs < 1)) {
        const fill = fillRate(rows, column);
        if (fill < 0.9) score *= fill;
        if (score < 0.5) continue;
      }
      candidates.push({ field, column, score, reason: `intitulé « ${header} » (${Math.round(hs * 100)} %), contenu conforme à ${Math.round(cs * 100)} %` });
    }
  });
  candidates.sort((a, b) => b.score - a.score || (a.field.required ? -1 : 1));
  const mapping: ColumnMapping = Object.fromEntries(def.fields.map((f) => [f.key, null]));
  const usedColumns = new Set<number>();
  const suggestions: FieldSuggestion[] = [];
  for (const c of candidates) {
    if (mapping[c.field.key] !== null || usedColumns.has(c.column)) continue;
    mapping[c.field.key] = c.column;
    usedColumns.add(c.column);
    suggestions.push({ field: c.field.key, column: c.column, confidence: Number(c.score.toFixed(2)), reason: c.reason });
  }
  for (const f of def.fields) {
    if (mapping[f.key] === null) suggestions.push({ field: f.key, column: null, confidence: 0, reason: "aucune colonne reconnue" });
  }
  const required = def.fields.filter((f) => f.required);
  const score = required.length === 0 ? 0 : required.reduce((sum, f) => sum + (suggestions.find((s) => s.field === f.key)?.confidence ?? 0), 0) / required.length;
  const unmappedColumns = headers.map((_, i) => i).filter((i) => !usedColumns.has(i) && !personalDataColumns.includes(i));
  return { mapping, suggestions, unmappedColumns, personalDataColumns, score };
}

/** Propose le jeu de données le plus probable pour une feuille. */
/**
 * Format « large » des relevés concurrents : une colonne Date puis une colonne par concurrent.
 * Renvoie les colonnes non reconnues dont le contenu est surtout un prix ou un statut
 * (« Complet », « Fermé »…). Vide si le fichier a une colonne Concurrent (format long).
 */
export function detectWideCompetitorColumns(headers: string[], rows: unknown[][], options: ParseOptions = DEFAULT_PARSE_OPTIONS): number[] {
  const s = suggestMapping(headers, rows, "competitor_rates", options);
  if (s.mapping.stay_date === null || s.mapping.stay_date === undefined) return [];
  const priceLike = (c: number): boolean => {
    const vals = rows.slice(0, 30).map((r) => r[c]).filter((v) => !isBlank(v));
    if (vals.length === 0) return false;
    const ok = vals.filter((v) => typeof v === "number" || /^[\d\s.,€]+$|complet|sold|épuisé|epuise|ferm|closed/i.test(String(v))).length;
    return ok / vals.length >= 0.7;
  };
  const nameCol = s.mapping.competitor_name;
  // Une vraie colonne « Concurrent » contient des noms ; si elle contient des prix, c'est un intitulé
  // de concurrent (« Hôtel X ») pris à tort pour la colonne des noms.
  if (nameCol !== null && nameCol !== undefined && !priceLike(nameCol)) return [];
  const candidates = nameCol !== null && nameCol !== undefined ? [...s.unmappedColumns, nameCol].sort((a, b) => a - b) : s.unmappedColumns;
  return candidates.filter((c) => {
    if (c === s.mapping.rate_amount) return false;
    if (isPersonalDataHeader(headers[c] ?? "")) return false;
    return priceLike(c);
  });
}

export function rankDatasets(headers: string[], rows: unknown[][], options: ParseOptions = DEFAULT_PARSE_OPTIONS): { dataset: DatasetId; score: number }[] {
  const wide = detectWideCompetitorColumns(headers, rows, options);
  return (Object.keys(DATASETS) as DatasetId[])
    .map((dataset) => {
      const s = suggestMapping(headers, rows, dataset, options);
      const optional = s.suggestions.filter((x) => x.column !== null && !DATASETS[dataset].fields.find((f) => f.key === x.field)?.required).length;
      // Une date + au moins deux colonnes de prix non reconnues : format large concurrents.
      const wideBonus = dataset === "competitor_rates" && wide.length >= 2 ? 0.5 : 0;
      return { dataset, score: Number((s.score + Math.min(optional, 6) * 0.03 + wideBonus).toFixed(3)) };
    })
    .sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------
// Modèles d'import
// ---------------------------------------------------------------------------

export interface ImportTemplate {
  id?: string;
  name: string;
  dataset: DatasetId;
  sourceSystem: string;
  headerSignature: string[];
  /** champ → intitulé de colonne (et non index : robuste à l'ajout d'une colonne dans l'export). */
  columnMapping: Record<string, string>;
  parseOptions: Partial<ParseOptions> & { defaultStatus?: string; revenueBasis?: string; wideCompetitorColumns?: string[] };
}

export function headerSignature(headers: string[]): string[] {
  return headers.map(normalizeToken).filter(Boolean);
}

export function templateFromMapping(
  name: string, dataset: DatasetId, sourceSystem: string, headers: string[], mapping: ColumnMapping,
  parseOptions: ImportTemplate["parseOptions"],
): ImportTemplate {
  const columnMapping: Record<string, string> = {};
  for (const [field, column] of Object.entries(mapping)) if (column !== null && headers[column] !== undefined) columnMapping[field] = headers[column];
  return { name, dataset, sourceSystem, headerSignature: headerSignature(headers), columnMapping, parseOptions };
}

/** Applique un modèle : renvoie le mapping, ou la liste des colonnes du modèle absentes du fichier. */
export function applyTemplate(template: ImportTemplate, headers: string[]): { mapping: ColumnMapping; missingColumns: string[] } {
  const normalized = headers.map(normalizeToken);
  const mapping: ColumnMapping = Object.fromEntries(DATASETS[template.dataset].fields.map((f) => [f.key, null]));
  const missingColumns: string[] = [];
  for (const [field, header] of Object.entries(template.columnMapping)) {
    const index = normalized.indexOf(normalizeToken(header));
    if (index >= 0) mapping[field] = index; else missingColumns.push(header);
  }
  return { mapping, missingColumns };
}

/** Trouve le modèle dont la signature couvre le mieux les en-têtes (indice de Jaccard ≥ 0,8). */
export function findMatchingTemplate(templates: ImportTemplate[], headers: string[]): { template: ImportTemplate; overlap: number } | null {
  const sig = new Set(headerSignature(headers));
  let best: { template: ImportTemplate; overlap: number } | null = null;
  for (const t of templates) {
    const tsig = new Set(t.headerSignature);
    const inter = [...tsig].filter((x) => sig.has(x)).length;
    const union = new Set([...tsig, ...sig]).size;
    const overlap = union === 0 ? 0 : inter / union;
    if (overlap >= 0.8 && applyTemplate(t, headers).missingColumns.length === 0 && (!best || overlap > best.overlap)) best = { template: t, overlap };
  }
  return best;
}
