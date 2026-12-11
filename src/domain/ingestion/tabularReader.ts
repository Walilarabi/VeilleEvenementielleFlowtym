/**
 * Lecture des fichiers tabulaires (Excel, CSV, JSON) en un format unique :
 * une ou plusieurs feuilles, chacune avec sa ligne d'en-tête détectée et ses lignes brutes.
 * Aucune interprétation métier ici : les valeurs restent brutes jusqu'à la validation.
 */
import * as XLSX from "xlsx";
import { isBlank, normalizeToken } from "./valueParsers";
import { readWorkbookWithExactDates } from "./excelDates";
import { isInstructionSheet } from "./flowtymModel";

export type FileFormat = "xlsx" | "csv" | "json";

export interface RawSheet {
  name: string;
  /** Index (0-based) de la ligne d'en-tête dans le fichier d'origine. */
  headerRowIndex: number;
  headers: string[];
  rows: unknown[][];
  /** Numéro de ligne du fichier (1-based, comme dans Excel) de chaque ligne de `rows`. */
  rowNumbers: number[];
}

export interface RawTable {
  format: FileFormat;
  sheets: RawSheet[];
  /** Informations utiles au rapport (séparateur CSV détecté, encodage…). */
  notes: string[];
}

export const MAX_IMPORT_ROWS = 100_000;

export function detectFormat(fileName: string): FileFormat | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (["xlsx", "xlsm", "xls", "ods"].includes(ext)) return "xlsx";
  if (["csv", "tsv", "txt"].includes(ext)) return "csv";
  if (ext === "json") return "json";
  return null;
}

/** Décode un CSV : UTF-8 (avec ou sans BOM), repli Windows-1252 si UTF-8 invalide (exports Excel FR). */
export function decodeText(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf-8 (BOM)" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf-16le" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

/** Choisit le séparateur le plus régulier parmi ; , tabulation et | sur les premières lignes. */
export function detectDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "").slice(0, 30);
  let best = ",", bestScore = -1;
  for (const candidate of [";", ",", "\t", "|"]) {
    // Les lignes de titre au-dessus du tableau n'ont qu'un champ : on retient le nombre de champs
    // le plus fréquent parmi les lignes qui en ont au moins deux.
    const counts = lines.map((l) => splitCsvLine(l, candidate).length).filter((c) => c >= 2);
    if (counts.length === 0) continue;
    const freq = new Map<number, number>();
    for (const c of counts) freq.set(c, (freq.get(c) ?? 0) + 1);
    const [mode, regular] = [...freq.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
    const score = regular * 10 + mode;
    if (score > bestScore) { best = candidate; bestScore = score; }
  }
  return best;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  return parseCsv(line, delimiter)[0] ?? [];
}

/** Analyseur CSV RFC 4180 (guillemets, guillemets doublés, retours ligne dans un champ). */
export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", inQuotes = false, i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; i++; continue; }
    if (ch === delimiter) { row.push(field); field = ""; i++; continue; }
    if (ch === "\r") { i++; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += ch; i++;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Détecte la ligne d'en-tête : la première ligne, parmi les 15 premières, qui contient au moins
 * deux cellules textuelles non numériques et qui est suivie d'une ligne au moins aussi remplie.
 * Gère les exports avec titre et lignes de contexte au-dessus du tableau (Lighthouse, PMS).
 */
export function detectHeaderRow(rows: unknown[][]): number {
  const filled = (r: unknown[] | undefined) => (r ?? []).filter((v) => !isBlank(v)).length;
  const textual = (r: unknown[]) => r.filter((v) => typeof v === "string" && v.trim() !== "" && !/^[-+]?[\d\s.,€%/:-]+$/.test(v.trim())).length;
  const limit = Math.min(rows.length, 15);
  let bestIndex = 0, bestScore = -1;
  for (let i = 0; i < limit; i++) {
    const r = rows[i] ?? [];
    const t = textual(r);
    if (t < 2) continue;
    const next = filled(rows[i + 1]);
    if (next === 0 && i + 1 < rows.length) continue;
    const score = t * 2 + Math.min(next, t) - i * 0.5;
    if (score > bestScore) { bestScore = score; bestIndex = i; }
  }
  return bestIndex;
}

function uniqueHeaders(raw: unknown[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((value, index) => {
    let h = String(value ?? "").replace(/\s+/g, " ").trim();
    if (!h) h = `Colonne ${index + 1}`;
    const key = normalizeToken(h);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n > 1 ? `${h} (${n})` : h;
  });
}

export function sheetFromMatrix(name: string, matrix: unknown[][], headerRowIndex = detectHeaderRow(matrix)): RawSheet {
  const width = Math.max(0, ...matrix.slice(headerRowIndex, headerRowIndex + 200).map((r) => r.length));
  const headerRaw = [...(matrix[headerRowIndex] ?? [])];
  while (headerRaw.length < width) headerRaw.push("");
  const headers = uniqueHeaders(headerRaw);
  const rows: unknown[][] = [];
  const rowNumbers: number[] = [];
  for (let i = headerRowIndex + 1; i < matrix.length; i++) {
    const r = matrix[i] ?? [];
    if (r.every(isBlank)) continue;
    rows.push(headers.map((_, c) => (r[c] === undefined ? "" : r[c])));
    rowNumbers.push(i + 1);
    if (rows.length > MAX_IMPORT_ROWS) throw new Error(`Fichier trop volumineux : plus de ${MAX_IMPORT_ROWS} lignes. Découpez-le par période.`);
  }
  return { name, headerRowIndex, headers, rows, rowNumbers };
}

export function readCsv(bytes: Uint8Array, name = "CSV"): RawTable {
  const { text, encoding } = decodeText(bytes);
  const delimiter = detectDelimiter(text);
  const matrix = parseCsv(text, delimiter);
  const label = delimiter === "\t" ? "tabulation" : `« ${delimiter} »`;
  return { format: "csv", sheets: [sheetFromMatrix(name, matrix)], notes: [`Encodage ${encoding}, séparateur ${label}.`] };
}

/** JSON : tableau d'objets, ou objet contenant un tableau d'objets (rows, data, records, items…). */
export function readJson(bytes: Uint8Array, name = "JSON"): RawTable {
  const { text } = decodeText(bytes);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch (error) {
    throw new Error("JSON invalide : " + (error instanceof Error ? error.message : "erreur de syntaxe"));
  }
  let records: unknown = parsed;
  let path = "racine";
  if (!Array.isArray(records) && records && typeof records === "object") {
    const entry = Object.entries(records as Record<string, unknown>).find(([, v]) => Array.isArray(v) && v.length > 0 && typeof v[0] === "object");
    if (entry) { records = entry[1]; path = entry[0]; }
  }
  if (!Array.isArray(records) || records.length === 0 || typeof records[0] !== "object" || records[0] === null) {
    throw new Error("Le JSON doit contenir un tableau d'objets (une entrée par ligne).");
  }
  const keys: string[] = [];
  for (const rec of records.slice(0, 500)) {
    for (const k of Object.keys(rec as object)) if (!keys.includes(k)) keys.push(k);
  }
  const matrix: unknown[][] = [keys, ...records.map((rec) => keys.map((k) => {
    const v = (rec as Record<string, unknown>)[k];
    return v !== null && typeof v === "object" ? JSON.stringify(v) : v;
  }))];
  return { format: "json", sheets: [sheetFromMatrix(name, matrix, 0)], notes: [`Tableau lu depuis « ${path} » (${records.length} entrées).`] };
}

export function readWorkbook(bytes: Uint8Array): RawTable {
  const workbook = readWorkbookWithExactDates(bytes);
  const sheets: RawSheet[] = [];
  for (const name of workbook.SheetNames) {
    // « Lisez-moi » du modèle FLOWTYM (et feuilles d'aide analogues) : texte, jamais des données.
    if (isInstructionSheet(name)) continue;
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[name], { header: 1, defval: "", raw: true, blankrows: false }) as unknown[][];
    if (matrix.length < 2) continue;
    sheets.push(sheetFromMatrix(name, matrix));
  }
  if (sheets.length === 0) throw new Error("Aucune feuille exploitable dans le classeur.");
  return { format: "xlsx", sheets, notes: [`${sheets.length} feuille(s) exploitable(s).`] };
}

export function readTabularFile(bytes: Uint8Array, fileName: string): RawTable {
  const format = detectFormat(fileName);
  if (format === "csv") return readCsv(bytes, fileName);
  if (format === "json") return readJson(bytes, fileName);
  if (format === "xlsx") return readWorkbook(bytes);
  throw new Error("Format non pris en charge. Formats acceptés : .xlsx, .xls, .csv, .tsv, .txt, .json. Un PDF doit d'abord être exporté en Excel ou CSV depuis l'outil source.");
}

/**
 * Formats dédiés déjà gérés par un import spécialisé et testé (ne pas les faire passer
 * par l'import générique, qui perdrait leur structure matricielle).
 */
export function detectSpecializedFormat(table: RawTable): "topsys_planning" | "lighthouse_rates" | null {
  for (const sheet of table.sheets) {
    const name = normalizeToken(sheet.name);
    const firstColumn = [sheet.headers, ...sheet.rows.slice(0, 50)].map((r) => normalizeToken(r[2] ?? ""));
    if (name === "planning" && firstColumn.some((v) => v === "left for sale")) return "topsys_planning";
    const headers = sheet.headers.map(normalizeToken);
    if (name === "tarifs" && headers.includes("jour") && headers.includes("date") && headers.includes("demande du marche")) return "lighthouse_rates";
  }
  return null;
}
