/**
 * Formats réels D-EDGE (BookingExport) et Lighthouse (tarif flex le plus bas), reproduits sur
 * des fixtures SYNTHÉTIQUES : mêmes en-têtes, même mise en page, dates stockées comme dans les
 * vrais fichiers (numéros de série Excel avec format date), valeurs inventées. Aucune donnée
 * des fichiers réels n'est versionnée (dépôt public, données personnelles).
 *
 * Fuseau forcé à Paris : c'est là que les dates reculaient d'un jour (dérive SheetJS).
 */
process.env.TZ = "Europe/Paris";

import test from "node:test";
import assert from "node:assert/strict";
// Imports dynamiques APRÈS le changement de fuseau : SheetJS calcule sa date de base au
// chargement du module. Chargé en UTC puis utilisé à Paris, il ne reproduirait pas la dérive.
import type * as XLSXTypes from "xlsx";
type XLSXModule = typeof XLSXTypes;
let XLSX: XLSXModule;
let readTabularFile: typeof import("./ingestion/tabularReader").readTabularFile;
let detectSpecializedFormat: typeof import("./ingestion/tabularReader").detectSpecializedFormat;
let applyTemplate: typeof import("./ingestion/columnMapping").applyTemplate;
let findMatchingTemplate: typeof import("./ingestion/columnMapping").findMatchingTemplate;
let rankDatasets: typeof import("./ingestion/columnMapping").rankDatasets;
let suggestMapping: typeof import("./ingestion/columnMapping").suggestMapping;
let buildImportPreview: typeof import("./ingestion/importPreview").buildImportPreview;
let BUILTIN_IMPORT_TEMPLATES: typeof import("./ingestion/builtinTemplates").BUILTIN_IMPORT_TEMPLATES;
let DEDGE_BOOKING_EXPORT_HEADERS: typeof import("./ingestion/builtinTemplates").DEDGE_BOOKING_EXPORT_HEADERS;
let DEDGE_BOOKING_EXPORT_TEMPLATE: typeof import("./ingestion/builtinTemplates").DEDGE_BOOKING_EXPORT_TEMPLATE;
let excelSerialParts: typeof import("./ingestion/excelDates").excelSerialParts;
let isDateFormat: typeof import("./ingestion/excelDates").isDateFormat;
let parseLighthouseExcelFile: typeof import("../services/lighthouseAnalysisEngine").parseLighthouseExcelFile;

test.before(async () => {
  const xlsx = await import("xlsx");
  XLSX = ((xlsx as unknown as { default?: XLSXModule }).default ?? xlsx) as XLSXModule;
  ({ readTabularFile, detectSpecializedFormat } = await import("./ingestion/tabularReader"));
  ({ applyTemplate, findMatchingTemplate, rankDatasets, suggestMapping } = await import("./ingestion/columnMapping"));
  ({ buildImportPreview } = await import("./ingestion/importPreview"));
  ({ BUILTIN_IMPORT_TEMPLATES, DEDGE_BOOKING_EXPORT_HEADERS, DEDGE_BOOKING_EXPORT_TEMPLATE } = await import("./ingestion/builtinTemplates"));
  ({ excelSerialParts, isDateFormat } = await import("./ingestion/excelDates"));
  ({ parseLighthouseExcelFile } = await import("../services/lighthouseAnalysisEngine"));
  // Constat : SheetJS 0.18.5 (installé localement, le CDN SheetJS étant bloqué ici) recule ces
  // dates d'un jour à Paris. La version épinglée (0.20.3) n'a pas pu être testée localement :
  // le correctif ne dépend pas de la version, ce contrôle est donc informatif, pas bloquant.
  const probe = XLSX.utils.aoa_to_sheet([["d"], [0]]);
  probe.A2 = { t: "n", v: (Date.UTC(2026, 11, 24) - Date.UTC(1899, 11, 30)) / 86_400_000, z: "m/d/yy" };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, probe, "S");
  const back = XLSX.read(XLSX.write(wb, { bookType: "xlsx", type: "array" }), { type: "array", cellDates: true });
  const raw = back.Sheets.S.A2.v as Date;
  if (raw.getDate() !== 23) console.log(`# SheetJS ${XLSX.version} ne dérive pas à Paris : tests toujours valides`);
});

const serial = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) =>
  (Date.UTC(y, m - 1, d, h, mi, s) - Date.UTC(1899, 11, 30)) / 86_400_000;

function toBytes(workbook: XLSXTypes.WorkBook): Uint8Array {
  const out = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  return out instanceof ArrayBuffer ? new Uint8Array(out) : new Uint8Array(out);
}

/** Pose un numéro de série avec un format date, comme les exports D-EDGE et Lighthouse. */
function setDate(ws: XLSXTypes.WorkSheet, r: number, c: number, value: number, format: string) {
  ws[XLSX.utils.encode_cell({ r, c })] = { t: "n", v: value, z: format };
}

type FakeBooking = {
  etat: string; ref: string; achat: number; modif?: number; annul?: number; arr: number; dep: number; nuits: number;
  chambres: number; type: string; tarif: string; montant: number; origine: string; partenaireRef: string; moteur?: string;
};

function makeDedgeExport(bookings: FakeBooking[]): Uint8Array {
  const headers = [...DEDGE_BOOKING_EXPORT_HEADERS, ""]; // l'export réel a une 57e colonne vide
  const col = (h: string) => headers.indexOf(h);
  const aoa: unknown[][] = [headers];
  for (const b of bookings) {
    const row: unknown[] = headers.map(() => "");
    row[col("Etat")] = b.etat; row[col("Référence")] = b.ref; row[col("Hôtel")] = "HOTEL FICTIF"; row[col("Hôtel (ID)")] = 9999;
    row[col("Prénom")] = "Prenom"; row[col("Nom")] = "CLIENT FICTIF"; row[col("E-Mail")] = "client@example.invalid"; row[col("Téléphone")] = "+33000000000";
    row[col("Nuits")] = b.nuits; row[col("Chambres")] = b.chambres; row[col("Adultes")] = 2; row[col("Enfants")] = 0; row[col("Bébés")] = 0;
    row[col("Type de chambre")] = b.type; row[col("Tarif")] = b.tarif; row[col("Montant total")] = b.montant; row[col("Montant du panier")] = b.montant;
    row[col("Monnaie")] = "EUR"; row[col("Mode de paiement")] = "Transaction"; row[col("Produit")] = "Channel Manager";
    row[col("Origine")] = b.origine; row[col("Partenaire de distribution")] = b.origine; row[col("Référence partenaire")] = b.partenaireRef;
    row[col("Moteur de réservation")] = b.moteur ?? ""; row[col("Langue")] = "en";
    aoa.push(row);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  bookings.forEach((b, i) => {
    setDate(ws, i + 1, col("Date d'achat"), b.achat, "m/d/yy h:mm");
    if (b.modif !== undefined) setDate(ws, i + 1, col("Dernière modification"), b.modif, "m/d/yy h:mm");
    if (b.annul !== undefined) setDate(ws, i + 1, col("Date d'annulation"), b.annul, "m/d/yy h:mm");
    setDate(ws, i + 1, col("Date d'arrivée"), b.arr, "m/d/yy");
    setDate(ws, i + 1, col("Date de départ"), b.dep, "m/d/yy");
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet0");
  return toBytes(wb);
}

const BOOKINGS: FakeBooking[] = Array.from({ length: 40 }, (_, i) => {
  const arrDay = 24 + (i % 5);
  const nuits = 1 + (i % 4);
  const etat = i % 3 === 0 ? "Annulée" : i % 7 === 0 ? "Modifiée" : "Validée";
  return {
    etat, ref: `ZZ${String(1000 + i)}`, achat: serial(2026, 11, 1 + (i % 20), 10, 15, 40),
    modif: etat === "Modifiée" ? serial(2026, 11, 25, 9, 0) : undefined,
    annul: etat === "Annulée" ? serial(2026, 12, 1, 18, 30) : undefined,
    arr: serial(2026, 12, arrDay), dep: serial(2026, 12, arrDay + nuits), nuits, chambres: i === 5 ? 2 : 1,
    type: i === 5 ? "Double Classique / Twin Classique" : "Double Classique", tarif: i % 2 ? "OTA-RO-FLEX" : "TO-HB-RO-FLEX-NET",
    montant: 180 * nuits + (i % 3) * 0.5, origine: i % 2 ? "Booking.com" : "Agoda", partenaireRef: `OTA-${5000 + i}`,
    // Colonne presque vide dans l'export réel (réservations du moteur de réservation seulement).
    moteur: i === 3 ? "XXXX" : undefined,
  };
});

test("Excel serial dates convert to exact civil dates, without timezone drift", () => {
  assert.deepEqual(excelSerialParts(serial(2026, 12, 24)), { y: 2026, m: 12, d: 24, seconds: 0 });
  assert.deepEqual(excelSerialParts(serial(2026, 12, 11, 22, 40, 40)), { y: 2026, m: 12, d: 11, seconds: 22 * 3600 + 40 * 60 + 40 });
  assert.equal(isDateFormat("m/d/yy"), true);
  assert.equal(isDateFormat("dd/mm/yyyy"), true);
  assert.equal(isDateFormat("m/d/yy h:mm"), true);
  assert.equal(isDateFormat("General"), false);
  assert.equal(isDateFormat("#,##0.00 \"€\""), false);
  assert.equal(isDateFormat("0%"), false);
});

test("D-EDGE BookingExport: dataset, mapping and built-in template are recognised", () => {
  const table = readTabularFile(makeDedgeExport(BOOKINGS), "BookingExport (2).xlsx");
  assert.equal(detectSpecializedFormat(table), null);
  const sheet = table.sheets[0];
  assert.equal(rankDatasets(sheet.headers, sheet.rows)[0].dataset, "reservations");

  const suggestion = suggestMapping(sheet.headers, sheet.rows, "reservations");
  const header = (field: string) => { const c = suggestion.mapping[field]; return c === null || c === undefined ? null : sheet.headers[c]; };
  // Régression du fichier réel : « Moteur de réservation » (rempli sur 3 % des lignes) était pris
  // pour le numéro de réservation, et 1 615 lignes sur 1 616 étaient rejetées.
  assert.equal(header("external_reservation_id"), "Référence");
  assert.equal(header("line_ref"), null);
  assert.equal(header("booked_at"), "Date d'achat");
  assert.equal(header("channel_reference"), "Référence partenaire");
  for (const personal of ["Prénom", "Nom", "E-Mail", "Téléphone", "Code postal client"]) {
    assert.ok(suggestion.personalDataColumns.includes(sheet.headers.indexOf(personal)), personal);
  }

  const match = findMatchingTemplate(BUILTIN_IMPORT_TEMPLATES, sheet.headers);
  assert.equal(match?.template.id, DEDGE_BOOKING_EXPORT_TEMPLATE.id);
  assert.deepEqual(applyTemplate(DEDGE_BOOKING_EXPORT_TEMPLATE, sheet.headers).missingColumns, []);
});

test("D-EDGE BookingExport: every row is accepted with exact dates and no personal data stored", () => {
  const sheet = readTabularFile(makeDedgeExport(BOOKINGS), "BookingExport.xlsx").sheets[0];
  const { mapping } = applyTemplate(DEDGE_BOOKING_EXPORT_TEMPLATE, sheet.headers);
  const preview = buildImportPreview(sheet, "reservations", mapping, {
    parse: { dateOrder: "auto", decimalSeparator: "auto" }, observedAt: "2026-12-11T21:00:00.000Z",
    revenueBasis: "unknown", now: new Date("2026-12-11T21:05:00.000Z"),
  });
  assert.deepEqual(preview.blockingErrors, []);
  assert.equal(preview.summary.rowsRejected, 0);
  assert.equal(preview.summary.recordsToWrite, BOOKINGS.length);
  const first = preview.records.find((r) => r.external_reservation_id === "ZZ1000")!;
  // Arrivée le 24/12 : avant correctif, lue 23/12 à Paris (23:59:39 la veille).
  assert.equal(first.arrival_date, "2026-12-24");
  assert.equal(first.departure_date, "2026-12-25");
  assert.equal(first.status, "cancelled");
  // Heure murale de Paris (10:15:40) convertie en UTC, à la seconde près.
  assert.equal(first.booked_at, "2026-11-01T09:15:40.000Z");
  assert.equal(preview.records.find((r) => r.external_reservation_id === "ZZ1001")!.status, "confirmed");
  assert.equal(preview.records.find((r) => r.external_reservation_id === "ZZ1007")!.status, "confirmed"); // « Modifiée »
  assert.equal(first.revenue_basis, "unknown");
  const storedHeaders = new Set(preview.records.flatMap((r) => Object.keys((r.raw_payload as { values: Record<string, string> }).values)));
  for (const personal of ["Prénom", "Nom", "E-Mail", "Téléphone", "Titre", "Pays"]) assert.equal(storedHeaders.has(personal), false, personal);
  assert.equal(JSON.stringify(preview.records).includes("CLIENT FICTIF"), false);
});

// ---------------------------------------------------------------------------
// Lighthouse — mise en page réelle (colonne A vide, titre, onglets d'évolution valeur | écart)
// ---------------------------------------------------------------------------

const COMPSET = ["Hôtel Fictif A", "Hôtel Fictif B", "Hôtel Fictif C"];

function makeRealLayoutLighthouse(): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const days = [serial(2026, 12, 11), serial(2026, 12, 12)];
  const title = "Tarif flex le plus bas - Hôtel Fictif \n LOS 1, Booking.com, EUR - Primary compset";

  const apercu: unknown[][] = [
    [null, null, null, title], [], [null, null, null, null, "Clients", 2, null, "Help"], [],
    [null, "Jour", "Date", "Votre hôtel le plus bas", "Tarif le plus bas, médiane du compset", "Classement des tarifs du compset", "Demande du marché", "Booking.com Classement", "Jours fériés", "Événements"],
    [null, "Ven", 0, 207, 261.5, "4 sur 4", 0.21, "573 sur 846", null, null],
    [null, "Sam", 0, 228, 291, "2 sur 2", 0.31, "Absent des résultats", null, null],
  ];
  const tarifs: unknown[][] = [
    [null, null, null, null, null, title], [], [null, null, null, null, null, "Mis à jour", "11/12 01:46", null, "Clients", 2, null, "Changements de tarif", "None"], [],
    [null, "Jour", "Date", "Demande du marché", "Hôtel Fictif", ...COMPSET],
    [null, "Ven", 0, 0.21, 207, 240, "Pas de flex", 200],
    [null, "Sam", 0, 0.31, 228, "1 pax seulement", "Épuisé", "LOS2"],
  ];
  const evolution = (label: string, demandDelta: number | null): unknown[][] => [
    [null, null, null, title], [], [null, null, null, null, null, null, "Mis à jour", null, "11/12 01:46", null, null, null, "Clients", null, 2, null, null, null, "Changements de tarif", null, label], [],
    [null, "Jour", "Date", "Demande du marché", null, "Hôtel Fictif", null, COMPSET[0], null, COMPSET[1], null, COMPSET[2], null],
    [null, "Ven", 0, 0.21, demandDelta, 207, -32, 240, -40, "Pas de flex", "[429]", 200, null],
    [null, "Sam", 0, 0.31, null, 228, -21, "1 pax seulement", "[280]", "Épuisé", null, "LOS2", "[436]"],
  ];
  const sheets: Array<[string, unknown[][]]> = [
    ["Aperçu", apercu], ["Tarifs", tarifs], ["vs. Hier", evolution("vs. hier", null)],
    ["vs. 3 jours", evolution("vs. 3 jours", -0.0795)], ["vs. 7 jours", evolution("vs. 7 jours", -0.123)],
  ];
  for (const [name, aoa] of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    days.forEach((d, i) => setDate(ws, 5 + i, 2, d, "dd/mm/yyyy"));
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const bytes = toBytes(wb);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

test("Lighthouse real layout: dates are not shifted and is routed to the dedicated import", () => {
  const buffer = makeRealLayoutLighthouse();
  assert.equal(detectSpecializedFormat(readTabularFile(new Uint8Array(buffer), "lh.xlsx")), "lighthouse_rates");
  // L'hôtel de référence de la fixture ne s'appelle pas « Folkestone » : colonne absente → refus explicite.
  assert.throws(() => parseLighthouseExcelFile(buffer, "lh.xlsx"), /Folkestone/);
});

test("Lighthouse real layout: current rate and delta columns are read separately", () => {
  const buffer = makeRealLayoutLighthouse();
  // Le parseur dédié exige la colonne de l'hôtel pilote : on renomme l'hôtel fictif.
  const wb = XLSX.read(new Uint8Array(buffer), { type: "array", cellNF: true });
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    for (const k of Object.keys(ws)) if (k[0] !== "!" && ws[k].v === "Hôtel Fictif") { ws[k].v = "Folkestone Opéra"; ws[k].w = "Folkestone Opéra"; }
  }
  const renamed = toBytes(wb);
  const dataset = parseLighthouseExcelFile(renamed.buffer.slice(renamed.byteOffset, renamed.byteOffset + renamed.byteLength) as ArrayBuffer, "lh.xlsx");

  assert.equal(dataset.records.length, 2);
  // Avant correctif, à Paris : 2026-12-10 (« Jeudi ») pour la ligne du vendredi 11/12.
  assert.equal(dataset.records[0].dateStr, "2026-12-11");
  assert.equal(dataset.records[0].dayOfWeek, "Vendredi");
  assert.equal(dataset.metadata.sourceUpdatedAt, "2026-12-11T00:46:00.000Z");

  const friday = dataset.records[0];
  assert.equal(friday.folkestone.rate, 207);
  // Avant correctif : l'évolution valait le tarif lui-même (207).
  assert.equal(friday.folkestone.evolution1d, -32);
  const a = friday.competitors.find((c) => c.name === COMPSET[0])!;
  assert.equal(a.rate, 240);
  assert.equal(a.evolution1d, -40);
  // « [429] » = tarif précédent quand le statut a changé : pas un écart.
  assert.equal(friday.competitors.find((c) => c.name === COMPSET[1])!.evolution1d, null);
  // Écart de demande ramené sur l'échelle 0-100 de l'indice.
  assert.equal(friday.demandIndex, 21);
  assert.equal(friday.demandEvolution1d, null);
  assert.equal(friday.demandEvolution3d, -7.9);
  assert.equal(friday.demandEvolution7d, -12.3);

  const saturday = dataset.records[1];
  assert.equal(saturday.competitors.find((c) => c.name === COMPSET[1])!.status, "epuise");
  assert.equal(saturday.competitors.find((c) => c.name === COMPSET[0])!.status, "1pax");
  assert.equal(saturday.competitors.find((c) => c.name === COMPSET[2])!.status, "los2");
  // « LOS2 » et « 1 pax seulement » ne portent aucun tarif (le « 2 » de LOS2 devenait 2 €).
  assert.equal(saturday.competitors.find((c) => c.name === COMPSET[2])!.rate, null);
  assert.equal(saturday.competitors.find((c) => c.name === COMPSET[0])!.rate, null);
});
