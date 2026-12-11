/**
 * Le modèle Excel FLOWTYM (public/modeles/FLOWTYM_modele_import_RMS.xlsx) doit rester compatible
 * avec l'import générique : en-têtes reconnus sans mapping manuel, dates sans décalage, aucune
 * erreur sur une copie remplie de valeurs SYNTHÉTIQUES (src/domain/fixtures/…, générée par
 * scripts/templates/generate_flowtym_import_model.py --filled, saisie comme dans Excel), et sur la
 * même copie ouverte puis réenregistrée par un tableur (LibreOffice Calc, en-têtes et validations
 * conservés, résultats des formules « Contrôle » mis en cache) : c'est l'état d'un fichier rendu par
 * l'hôtel.
 *
 * Fuseau forcé à Paris : c'est là que les dates Excel reculaient d'un jour (dérive SheetJS).
 */
process.env.TZ = "Europe/Paris";

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type * as XLSXTypes from "xlsx";

type XLSXModule = typeof XLSXTypes;
let XLSX: XLSXModule;
let readTabularFile: typeof import("./ingestion/tabularReader").readTabularFile;
let findMatchingTemplate: typeof import("./ingestion/columnMapping").findMatchingTemplate;
let applyTemplate: typeof import("./ingestion/columnMapping").applyTemplate;
let suggestMapping: typeof import("./ingestion/columnMapping").suggestMapping;
let rankDatasets: typeof import("./ingestion/columnMapping").rankDatasets;
let buildImportPreview: typeof import("./ingestion/importPreview").buildImportPreview;
let BUILTIN_IMPORT_TEMPLATES: typeof import("./ingestion/builtinTemplates").BUILTIN_IMPORT_TEMPLATES;
let model: typeof import("./ingestion/flowtymModel");

const MODEL = fileURLToPath(new URL("../../public/modeles/FLOWTYM_modele_import_RMS.xlsx", import.meta.url));
const FILLED = fileURLToPath(new URL("./fixtures/FLOWTYM_modele_rempli_synthetique.xlsx", import.meta.url));
const RESAVED = fileURLToPath(new URL("./fixtures/FLOWTYM_modele_rempli_synthetique_reenregistre.xlsx", import.meta.url));
const OBSERVED_AT = "2026-12-11T17:00:00.000Z";
const NOW = new Date("2026-12-12T08:00:00.000Z");

test.before(async () => {
  const xlsx = await import("xlsx");
  XLSX = ((xlsx as unknown as { default?: XLSXModule }).default ?? xlsx) as XLSXModule;
  ({ readTabularFile } = await import("./ingestion/tabularReader"));
  ({ findMatchingTemplate, applyTemplate, suggestMapping, rankDatasets } = await import("./ingestion/columnMapping"));
  ({ buildImportPreview } = await import("./ingestion/importPreview"));
  ({ BUILTIN_IMPORT_TEMPLATES } = await import("./ingestion/builtinTemplates"));
  model = await import("./ingestion/flowtymModel");
});

function previewFor(sheetName: string, useTemplate = true, file = FILLED) {
  const table = readTabularFile(new Uint8Array(readFileSync(file)), "FLOWTYM_2026-12-11.xlsx");
  const sheet = table.sheets.find((s) => s.name === sheetName);
  assert.ok(sheet, `feuille ${sheetName} lue`);
  const spec = model.FLOWTYM_MODEL_SHEETS.find((s) => s.sheetName === sheetName)!;
  let mapping;
  let parse = { dateOrder: "dmy" as const, decimalSeparator: "auto" as const };
  let revenueBasis: "net_of_tax" | "gross" | "unknown" = "unknown";
  if (useTemplate) {
    const match = findMatchingTemplate(BUILTIN_IMPORT_TEMPLATES, sheet.headers);
    assert.ok(match, `modèle fourni reconnu pour ${sheetName}`);
    assert.equal(match.template.dataset, spec.dataset);
    assert.equal(match.overlap, 1);
    mapping = applyTemplate(match.template, sheet.headers).mapping;
    parse = { ...parse, ...match.template.parseOptions } as typeof parse;
    revenueBasis = (match.template.parseOptions.revenueBasis as typeof revenueBasis) ?? "unknown";
  } else {
    mapping = suggestMapping(sheet.headers, sheet.rows, spec.dataset, parse).mapping;
  }
  const preview = buildImportPreview(sheet, spec.dataset, mapping, { parse, observedAt: OBSERVED_AT, revenueBasis, defaultCurrency: "EUR", now: NOW });
  return { sheet, preview, mapping, spec };
}

function assertClean(sheetName: string, useTemplate = true, file = FILLED) {
  const { preview } = previewFor(sheetName, useTemplate, file);
  assert.deepEqual(preview.blockingErrors, [], `${sheetName} : aucune erreur bloquante`);
  const errors = preview.issues.filter((i) => i.severity === "error");
  assert.deepEqual(errors, [], `${sheetName} : aucune erreur de ligne`);
  assert.equal(preview.summary.rowsRejected, 0);
  return preview;
}

test("modèle vierge : en-têtes identiques à la définition, Lisez-moi en premier, aucune macro", () => {
  const bytes = readFileSync(MODEL);
  const wb = XLSX.read(bytes, { type: "buffer", bookVBA: true });
  assert.equal(wb.SheetNames[0], model.FLOWTYM_MODEL_INSTRUCTIONS_SHEET);
  assert.deepEqual(wb.SheetNames.slice(1), model.FLOWTYM_MODEL_SHEETS.map((s) => s.sheetName));
  for (const spec of model.FLOWTYM_MODEL_SHEETS) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[spec.sheetName], { header: 1, defval: "", blankrows: false }) as unknown[][];
    assert.deepEqual(rows[0], spec.columns.map((c) => c.header), `en-têtes de ${spec.sheetName}`);
  }
  assert.equal((wb as { vbaraw?: unknown }).vbaraw, undefined, "pas de projet VBA");
  // Un .xlsx (et non .xlsm) ne peut pas porter de macro ; on vérifie aussi l'archive.
  assert.equal(bytes.includes(Buffer.from("vbaProject")), false);
});

test("modèle vierge : rien à importer, aucune ligne fantôme créée par les formules ou les formats", () => {
  assert.throws(() => readTabularFile(new Uint8Array(readFileSync(MODEL)), "FLOWTYM_modele_import_RMS.xlsx"), /Aucune feuille exploitable/);
});

test("copie remplie : la feuille Lisez-moi (et ses exemples) n'est jamais proposée à l'import", () => {
  const table = readTabularFile(new Uint8Array(readFileSync(FILLED)), "x.xlsx");
  assert.deepEqual(table.sheets.map((s) => s.name), model.FLOWTYM_MODEL_SHEETS.map((s) => s.sheetName));
  assert.equal(model.isInstructionSheet("Lisez-moi"), true);
  assert.equal(model.isInstructionSheet("Performance journalière"), false);
  const first = model.pickInitialSheetIndex(table, (h) => findMatchingTemplate(BUILTIN_IMPORT_TEMPLATES, h) !== null);
  assert.equal(table.sheets[first].name, "Performance journalière");
});

test("performance journalière : sans erreur, dates exactes, case vide = inconnu (jamais 0)", () => {
  const preview = assertClean("Performance journalière");
  assert.equal(preview.records.length, 14);
  const byDate = new Map(preview.records.map((r) => [r.stay_date, r]));
  assert.deepEqual(preview.summary.dateRange, { start: "2026-12-12", end: "2026-12-25" });
  const first = byDate.get("2026-12-12")!;
  assert.equal(first.total_rooms, 45);
  assert.equal(first.out_of_order_rooms, 2);
  assert.equal(first.rooms_sold, 38);
  assert.equal(first.rooms_available, 5);
  assert.equal(first.room_revenue, 3990);
  assert.equal(first.current_bar, 139);
  const last = byDate.get("2026-12-25")!;
  assert.equal(last.rooms_available, null);
  assert.equal(last.room_revenue, null);
  assert.equal(last.current_bar, null);
  assert.equal(last.rooms_sold, 35);
  // La colonne « Contrôle » n'est pas importée.
  assert.equal(Object.keys(first).some((k) => /contr/i.test(k)), false);
});

test("budget : mois reconnus comme objectifs mensuels", () => {
  const preview = assertClean("Budget");
  assert.deepEqual(preview.records.map((r) => [r.granularity, r.period_start]), [["month", "2027-01-01"], ["month", "2027-02-01"], ["month", "2027-03-01"]]);
  assert.equal(preview.records[1].occupancy_target_pct, null);
  assert.equal(preview.records[2].rooms_sold_target, null);
  assert.equal(preview.records[0].room_revenue_target, 123900);
});

test("réservations : multi-chambres sans conflit, statuts, montants déclarés HT", () => {
  const preview = assertClean("Réservations");
  assert.equal(preview.records.length, 5);
  const keys = preview.records.map((r) => r.reservation_key);
  assert.ok(keys.includes("SYNTH-002#1") && keys.includes("SYNTH-002#2"));
  const cancelled = preview.records.find((r) => r.external_reservation_id === "SYNTH-003")!;
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.cancelled_at, "2026-11-20T00:00:00.000Z");
  assert.equal(cancelled.arrival_date, "2026-12-18");
  assert.equal(preview.records.find((r) => r.external_reservation_id === "SYNTH-004")!.status, "tentative");
  assert.ok(preview.records.every((r) => r.revenue_basis === "net_of_tax"));
  assert.equal(preview.records.find((r) => r.external_reservation_id === "SYNTH-004")!.room_revenue, null);
});

test("tarifs concurrents et demande marché : sans erreur, « Complet » sans tarif", () => {
  const comp = assertClean("Tarifs concurrents");
  assert.equal(comp.records.length, 4);
  const full = comp.records.find((r) => r.competitor_name === "Hôtel Synthétique C")!;
  assert.equal(full.availability_status, "sold_out");
  assert.equal(full.rate_amount, null);
  assert.equal(comp.records.find((r) => r.stay_date === "2026-12-13")!.breakfast_included, true);
  const demand = assertClean("Demande marché");
  assert.deepEqual(demand.records.map((r) => [r.stay_date, r.demand_index, r.demand_level, r.market_occupancy_pct]), [
    ["2026-12-12", 62, "elevee", null], ["2026-12-13", 48, "normale", 71.5], ["2026-12-14", null, "faible", null],
  ]);
});

test("sans les modèles fournis (colonnes retirées, modèle non reconnu) : la détection par intitulés mappe toutes les colonnes", () => {
  for (const spec of model.FLOWTYM_MODEL_SHEETS) {
    const { sheet, mapping } = previewFor(spec.sheetName, false);
    for (const c of spec.columns) {
      if (c.field === null) continue;
      assert.equal(mapping[c.field], sheet.headers.indexOf(c.header), `${spec.sheetName} : « ${c.header} » → ${c.field}`);
    }
    assert.equal(rankDatasets(sheet.headers, sheet.rows)[0].dataset, spec.dataset, `${spec.sheetName} : jeu de données détecté`);
    assertClean(spec.sheetName, false);
  }
});

test("copie réenregistrée par un tableur : mêmes enregistrements, colonne Contrôle (« OK ») ignorée", () => {
  for (const spec of model.FLOWTYM_MODEL_SHEETS) {
    const original = assertClean(spec.sheetName, true, FILLED);
    const resaved = assertClean(spec.sheetName, true, RESAVED);
    const strip = (records: typeof original.records) => records.map(({ raw_payload: _raw, ...rest }) => rest);
    assert.deepEqual(strip(resaved.records), strip(original.records), `${spec.sheetName} : identique après réenregistrement`);
  }
});
