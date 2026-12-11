/**
 * Tests de l'import générique (lecture, mapping, validation) sur des fichiers SYNTHÉTIQUES
 * (docs/examples/ingestion). Aucun de ces fichiers ne provient d'un hôtel ou d'un outil réel.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as XLSX from "xlsx";
import { readTabularFile, readCsv, detectDelimiter, parseCsv, detectHeaderRow, detectSpecializedFormat, decodeText } from "./ingestion/tabularReader";
import { suggestMapping, rankDatasets, templateFromMapping, applyTemplate, findMatchingTemplate, isPersonalDataHeader, detectWideCompetitorColumns } from "./ingestion/columnMapping";
import { buildImportPreview, issuesToCsv, canonicalImportContent } from "./ingestion/importPreview";
import { parseDateValue, parseNumberValue, parseDateTimeValue, parseMonthValue, DEFAULT_PARSE_OPTIONS } from "./ingestion/valueParsers";

const NOW = new Date("2026-12-11T12:00:00Z");
const OBSERVED = "2026-12-10T06:00:00.000Z";
const example = (name: string) => new Uint8Array(readFileSync(new URL(`../../docs/examples/ingestion/${name}`, import.meta.url)));
const opts = (extra = {}) => ({ parse: DEFAULT_PARSE_OPTIONS, observedAt: OBSERVED, now: NOW, ...extra });

test("valeurs : dates FR/ISO/Excel, nombres FR, aucune valeur vide ne devient 0", () => {
  assert.deepEqual(parseDateValue("20/12/2026"), { ok: true, value: "2026-12-20" });
  assert.deepEqual(parseDateValue("2026-12-20"), { ok: true, value: "2026-12-20" });
  assert.deepEqual(parseDateValue(46376), { ok: true, value: "2026-12-20" });
  assert.deepEqual(parseDateValue("20 déc. 2026"), { ok: true, value: "2026-12-20" });
  assert.equal(parseDateValue("31/02/2026").ok, false);
  assert.deepEqual(parseDateValue("12/20/2026"), { ok: true, value: "2026-12-20" }, "mois > 12 en 2e position : ordre MJA déduit");
  assert.deepEqual(parseNumberValue("7 220,50 €"), { ok: true, value: 7220.5 });
  assert.deepEqual(parseNumberValue("1,234.56"), { ok: true, value: 1234.56 });
  assert.equal(parseNumberValue("1,234").ok, false, "virgule ambiguë refusée en mode auto");
  assert.deepEqual(parseNumberValue("1,234", { ...DEFAULT_PARSE_OPTIONS, decimalSeparator: "," }), { ok: true, value: 1.234 });
  const blank = parseNumberValue("");
  assert.equal(blank.ok, false);
  assert.equal(!blank.ok && blank.empty, true);
  assert.equal(parseNumberValue("Complet").ok, false);
  assert.deepEqual(parseDateTimeValue("02/11/2026 09:14"), { ok: true, value: "2026-11-02T09:14:00.000Z" });
  assert.deepEqual(parseMonthValue("juin 2027"), { ok: true, value: "2027-06-01" });
  assert.deepEqual(parseMonthValue("06/2027"), { ok: true, value: "2027-06-01" });
});

test("lecture CSV : séparateur, guillemets, encodage Windows-1252, ligne d'en-tête décalée", () => {
  assert.equal(detectDelimiter("a;b;c\n1;2;3"), ";");
  assert.equal(detectDelimiter("a,b,c\n1,\"2,5\",3"), ",");
  assert.deepEqual(parseCsv('a,"b ""x"", y",c\n1,"multi\nligne",3', ","), [["a", 'b "x", y', "c"], ["1", "multi\nligne", "3"]]);
  const latin1 = new Uint8Array([0x41, 0x72, 0x72, 0x69, 0x76, 0xe9, 0x65]); // « Arrivée » en Windows-1252
  assert.equal(decodeText(latin1).text, "Arrivée");
  assert.equal(detectHeaderRow([["Export du 10/12/2026"], [], ["Date", "Chambres vendues", "CA"], ["2026-12-20", 3, 100]]), 2);
  const t = readCsv(new TextEncoder().encode("Rapport PMS\nGénéré le 10/12\n\nDate;Vendues\n2026-12-20;3\n"));
  assert.deepEqual(t.sheets[0].headers, ["Date", "Vendues"]);
  assert.deepEqual(t.sheets[0].rowNumbers, [5]);
});

test("réservations : mapping automatique, données personnelles exclues, doublon et incohérence détectés", () => {
  const table = readTabularFile(example("EXEMPLE_SYNTHETIQUE_reservations.csv"), "x.csv");
  const sheet = table.sheets[0];
  assert.equal(rankDatasets(sheet.headers, sheet.rows)[0].dataset, "reservations");
  const s = suggestMapping(sheet.headers, sheet.rows, "reservations");
  const col = (field: string) => (s.mapping[field] === null ? null : sheet.headers[s.mapping[field] as number]);
  assert.equal(col("external_reservation_id"), "N° résa");
  assert.equal(col("status"), "Statut");
  assert.equal(col("arrival_date"), "Arrivée");
  assert.equal(col("departure_date"), "Départ");
  assert.equal(col("channel_reference"), "Réf. canal");
  assert.equal(col("room_revenue"), "Montant hébergement");
  assert.equal(col("cancelled_at"), "Date d'annulation");
  assert.deepEqual(s.personalDataColumns.map((i) => sheet.headers[i]), ["Nom client"]);

  const preview = buildImportPreview(sheet, "reservations", s.mapping, opts({ revenueBasis: "gross" }));
  assert.deepEqual(preview.blockingErrors, []);
  assert.equal(preview.summary.rowsRead, 7);
  assert.equal(preview.summary.duplicatesInFile, 1);
  assert.equal(preview.summary.recordsToWrite, 5);
  const bad = preview.rows.find((r) => r.status === "error");
  assert.ok(bad && bad.issues.some((i) => i.code === "departure_before_arrival"), "départ avant arrivée rejeté");
  const cancelled = preview.records.find((r) => r.external_reservation_id === "SYN-1002");
  assert.equal(cancelled?.status, "cancelled");
  assert.equal(cancelled?.cancelled_at, "2026-11-05T08:02:00.000Z");
  assert.equal(cancelled?.room_revenue, 402.3);
  assert.equal(preview.records.find((r) => r.external_reservation_id === "SYN-1004")?.status, "no_show");
  assert.equal(preview.records.find((r) => r.external_reservation_id === "SYN-1005")?.status, "tentative");
  // Aucune donnée personnelle dans ce qui sera stocké.
  assert.ok(!JSON.stringify(preview.records).includes("Client Fictif"));
  assert.match(issuesToCsv(preview.issues), /Départ \(2027-01-14\) antérieur/);
});

test("réservations : sans colonne statut, l'import est bloqué tant que l'utilisateur ne choisit pas", () => {
  const csv = "Booking ID,Arrival,Departure,Total\nA1,2026-12-20,2026-12-21,100\n";
  const sheet = readCsv(new TextEncoder().encode(csv)).sheets[0];
  const s = suggestMapping(sheet.headers, sheet.rows, "reservations");
  assert.ok(buildImportPreview(sheet, "reservations", s.mapping, opts()).blockingErrors.some((e) => e.includes("Statut")));
  const ok = buildImportPreview(sheet, "reservations", s.mapping, opts({ defaultStatus: "confirmed" }));
  assert.deepEqual(ok.blockingErrors, []);
  assert.equal(ok.records[0].status, "confirmed");
});

test("réservations : même numéro avec valeurs différentes = contradiction (jamais un choix silencieux)", () => {
  const csv = "Booking ID;Status;Arrival;Departure;Total\nA1;confirmed;2026-12-20;2026-12-21;100\nA1;confirmed;2026-12-20;2026-12-21;120\n";
  const sheet = readCsv(new TextEncoder().encode(csv)).sheets[0];
  const p = buildImportPreview(sheet, "reservations", suggestMapping(sheet.headers, sheet.rows, "reservations").mapping, opts());
  assert.equal(p.summary.conflictsInFile, 1);
  assert.equal(p.records.length, 0);
  assert.ok(p.issues.some((i) => i.message.includes("multi-chambres")));
});

test("performance journalière : inconnu reste inconnu, surbooking signalé, incohérences rejetées", () => {
  const sheet = readTabularFile(example("EXEMPLE_SYNTHETIQUE_performance_journaliere.csv"), "p.csv").sheets[0];
  assert.equal(rankDatasets(sheet.headers, sheet.rows)[0].dataset, "daily_performance");
  const s = suggestMapping(sheet.headers, sheet.rows, "daily_performance");
  const p = buildImportPreview(sheet, "daily_performance", s.mapping, opts({ hotelCapacity: 45 }));
  assert.deepEqual(p.blockingErrors, []);
  const d22 = p.records.find((r) => r.stay_date === "2026-12-22");
  assert.ok(d22, "une date avec seulement les chambres totales reste importée");
  assert.equal(d22?.rooms_sold, null, "vendues inconnues ≠ 0");
  assert.equal(d22?.room_revenue, null);
  const d20 = p.records.find((r) => r.stay_date === "2026-12-20");
  assert.equal(d20?.room_revenue, 7220);
  // 24/12 : 46 vendues pour 45 chambres et TO 102 % → TO hors bornes = ligne rejetée.
  assert.ok(p.rows.find((r) => r.rowNumber === 6)?.issues.some((i) => i.code === "invalid_occupancy"));
  assert.equal(p.records.some((r) => r.stay_date === "2026-12-24"), false);
});

test("tarifs concurrents au format large : « Complet » sans prix, cellule vide ignorée, tarif aberrant signalé", () => {
  const sheet = readTabularFile(example("EXEMPLE_SYNTHETIQUE_tarifs_concurrents_large.csv"), "c.csv").sheets[0];
  const s = suggestMapping(sheet.headers, sheet.rows, "competitor_rates");
  assert.equal(sheet.headers[s.mapping.stay_date as number], "Date");
  // Détection automatique (régression trouvée en test navigateur : le fichier était proposé comme « performance »).
  assert.equal(rankDatasets(sheet.headers, sheet.rows)[0].dataset, "competitor_rates");
  const wide = detectWideCompetitorColumns(sheet.headers, sheet.rows);
  assert.deepEqual(wide, [1, 2, 3, 4]);
  const p = buildImportPreview(sheet, "competitor_rates", { ...s.mapping, competitor_name: null, rate_amount: null }, opts({ wideCompetitorColumns: wide }));
  assert.deepEqual(p.blockingErrors, []);
  assert.equal(p.summary.emptyCellsIgnored, 1);
  assert.equal(p.records.length, 11);
  const soldOut = p.records.find((r) => r.competitor_name === "Hôtel Fictif Gamma" && r.stay_date === "2026-12-20");
  assert.deepEqual([soldOut?.availability_status, soldOut?.rate_amount], ["sold_out", null]);
  assert.ok(p.issues.some((i) => i.code === "rate_outlier" && i.message.includes("1990")));
});

test("demande du marché en JSON : fractions 0-1 converties en indice 0-100", () => {
  const sheet = readTabularFile(example("EXEMPLE_SYNTHETIQUE_demande_marche.json"), "d.json").sheets[0];
  const s = suggestMapping(sheet.headers, sheet.rows, "market_demand");
  const p = buildImportPreview(sheet, "market_demand", s.mapping, opts());
  assert.deepEqual(p.records.map((r) => r.demand_index), [62, 71, 35]);
  assert.ok(p.notes.some((n) => n.includes("fractions")));
});

test("budget mensuel : mois reconnus, contrôle chambres × ADR = CA", () => {
  const sheet = readTabularFile(example("EXEMPLE_SYNTHETIQUE_budget_mensuel.csv"), "b.csv").sheets[0];
  const s = suggestMapping(sheet.headers, sheet.rows, "budget_targets");
  const p = buildImportPreview(sheet, "budget_targets", s.mapping, opts());
  assert.deepEqual(p.records.map((r) => [r.granularity, r.period_start]), [["month", "2027-01-01"], ["month", "2027-02-01"], ["month", "2027-03-01"]]);
  assert.equal(p.issues.filter((i) => i.code === "budget_mismatch").length, 0);
});

test("date d'extraction dans le futur : import bloqué", () => {
  const sheet = readTabularFile(example("EXEMPLE_SYNTHETIQUE_budget_mensuel.csv"), "b.csv").sheets[0];
  const p = buildImportPreview(sheet, "budget_targets", suggestMapping(sheet.headers, sheet.rows, "budget_targets").mapping, opts({ observedAt: "2027-01-01T00:00:00Z" }));
  assert.ok(p.blockingErrors.some((e) => e.includes("futur")));
});

test("modèles d'import : réappliqués par intitulé même si les colonnes changent d'ordre", () => {
  const sheet = readTabularFile(example("EXEMPLE_SYNTHETIQUE_reservations.csv"), "x.csv").sheets[0];
  const s = suggestMapping(sheet.headers, sheet.rows, "reservations");
  const tpl = templateFromMapping("Export test", "reservations", "dedge", sheet.headers, s.mapping, { revenueBasis: "gross" });
  const reordered = [...sheet.headers].reverse();
  const { mapping, missingColumns } = applyTemplate(tpl, reordered);
  assert.deepEqual(missingColumns, []);
  assert.equal(reordered[mapping.external_reservation_id as number], "N° résa");
  assert.equal(findMatchingTemplate([tpl], reordered)?.template.name, "Export test");
  assert.equal(findMatchingTemplate([tpl], ["Date", "Prix"]), null);
});

test("formats spécialisés reconnus et renvoyés vers leurs imports dédiés", () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Planning du 10 décembre 2026 08:00:00", "", "", "2026-12-20"], ["Double", "", "Left for sale", 3], ["Double", "BAR - Best", "Price (EUR)", 150]]), "Planning");
  const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
  assert.equal(detectSpecializedFormat(readTabularFile(bytes, "p.xlsx")), "topsys_planning");
  assert.equal(detectSpecializedFormat(readTabularFile(example("EXEMPLE_SYNTHETIQUE_budget_mensuel.csv"), "b.csv")), null);
});

test("données personnelles : intitulés détectés sans faux positifs métier", () => {
  for (const h of ["Nom client", "E-mail", "Téléphone", "Guest name", "Adresse"]) assert.equal(isPersonalDataHeader(h), true, h);
  for (const h of ["Nom de l'hôtel", "Type de chambre", "Plan tarifaire", "Canal"]) assert.equal(isPersonalDataHeader(h), false, h);
});

test("idempotence : même contenu normalisé = même empreinte, quel que soit l'ordre des lignes", () => {
  const a = [{ natural_key: "1", x: 1, raw_payload: { row: 2 } }, { natural_key: "2", x: 2, raw_payload: { row: 3 } }];
  const b = [{ natural_key: "2", x: 2, raw_payload: { row: 9 } }, { natural_key: "1", x: 1, raw_payload: { row: 8 } }];
  assert.equal(canonicalImportContent("market_demand", "manual", OBSERVED, a), canonicalImportContent("market_demand", "manual", OBSERVED, b));
  assert.notEqual(canonicalImportContent("market_demand", "manual", OBSERVED, a), canonicalImportContent("market_demand", "manual", "2026-12-09T06:00:00Z", a));
});
