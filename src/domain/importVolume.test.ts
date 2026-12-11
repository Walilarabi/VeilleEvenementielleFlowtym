/**
 * Import d'un gros fichier Excel de réservations — DONNÉES SYNTHÉTIQUES (aucun export réel).
 * Vérifie qu'aucune étape (lecture, mapping, contrôle, écriture par lots) ne perd de lignes
 * en silence, et que les plafonds sont des refus explicites.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { readTabularFile, MAX_IMPORT_ROWS } from "./ingestion/tabularReader";
import { suggestMapping } from "./ingestion/columnMapping";
import { buildImportPreview } from "./ingestion/importPreview";
import { DEFAULT_PARSE_OPTIONS } from "./ingestion/valueParsers";
import { runIngestion } from "../services/manualIngestionRepository";

const ROWS = 60_000;
const OBSERVED = "2027-01-15T06:00:00.000Z";

function syntheticWorkbook(rows: number): Uint8Array {
  const header = ["N° résa", "Réf. canal", "Statut", "Date de création", "Arrivée", "Départ", "Chambres", "Type de chambre", "Canal", "Montant hébergement", "Devise"];
  const data: unknown[][] = [["Export réservations SYNTHÉTIQUE"], [], header];
  for (let i = 0; i < rows; i++) {
    const arrival = new Date(Date.UTC(2024, 0, 1) + (i % 1400) * 86_400_000);
    const departure = new Date(arrival.getTime() + (1 + (i % 4)) * 86_400_000);
    const created = new Date(arrival.getTime() - (5 + (i % 90)) * 86_400_000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    data.push([`SYNTH-${1_000_000 + i}`, i % 3 ? `SYNTH-OTA-${i}` : "", i % 17 === 0 ? "Annulée" : "Confirmée", fmt(created), fmt(arrival), fmt(departure),
      1, ["SYNTH Standard", "SYNTH Supérieure"][i % 2], i % 3 ? "Booking.com" : "Direct", 120 + (i % 200), "EUR"]);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(data), "Réservations");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

test(`Excel de ${ROWS.toLocaleString("fr-FR")} réservations : lu, contrôlé et écrit en entier, par lots`, async () => {
  const t0 = Date.now();
  const bytes = syntheticWorkbook(ROWS);
  const t1 = Date.now();
  const sheet = readTabularFile(bytes, "export-synthetique.xlsx").sheets[0];
  const t2 = Date.now();
  assert.equal(sheet.rows.length, ROWS, "lecture : aucune ligne perdue");
  const mapping = suggestMapping(sheet.headers, sheet.rows, "reservations").mapping;
  const preview = buildImportPreview(sheet, "reservations", mapping, { parse: DEFAULT_PARSE_OPTIONS, observedAt: OBSERVED, revenueBasis: "gross", now: new Date("2027-01-15T12:00:00Z") });
  const t3 = Date.now();
  assert.deepEqual(preview.blockingErrors, []);
  assert.equal(preview.records.length, ROWS, "contrôle : chaque ligne donne un enregistrement");

  // Faux client : l'écriture passe par la RPC ingest_normalized_rows, lot par lot.
  const batches: number[] = [];
  let finished: any = null;
  const supabase: any = {
    from: (table: string) => {
      assert.equal(table, "data_ingestion_jobs");
      const q: any = {
        select: () => q, eq: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: () => ({ select: () => ({ single: async () => ({ data: { id: "SYNTH-JOB" }, error: null }) }) }),
        update: (patch: any) => { finished = patch; return { eq: async () => ({ error: null }) }; },
      };
      return q;
    },
    rpc: async (_name: string, args: any) => {
      assert.ok(args.p_rows.length <= 5000, "un lot ne dépasse jamais la limite de la RPC (5 000)");
      batches.push(args.p_rows.length);
      return { data: { received: args.p_rows.length, inserted: args.p_rows.length, alreadyPresent: 0 }, error: null };
    },
  };
  const result = await runIngestion(supabase, {
    hotel: { id: "SYNTH-HOTEL", organization_id: "SYNTH-ORG" } as any, userId: "SYNTH-USER", dataset: "reservations", sourceSystem: "d_edge",
    transport: "file", observedAt: OBSERVED, records: preview.records, rowsRead: ROWS, rowsRejected: 0, issues: preview.issues,
  });
  const t4 = Date.now();
  assert.equal(result.inserted, ROWS);
  assert.equal(batches.reduce((a, b) => a + b, 0), ROWS, "écriture : toutes les lignes envoyées");
  assert.equal(batches.length, Math.ceil(ROWS / 1000));
  assert.equal(finished.status, "completed");
  assert.equal(finished.records_written, ROWS);
  console.log(`# volume import : génération ${t1 - t0} ms, lecture ${t2 - t1} ms, contrôle ${t3 - t2} ms, écriture simulée ${t4 - t3} ms (${batches.length} lots)`);
});

test("au-delà du plafond de lignes d'un fichier : refus explicite, pas de lecture partielle", () => {
  assert.throws(() => readTabularFile(syntheticWorkbook(MAX_IMPORT_ROWS + 1), "trop-gros.xlsx"), /plus de 100000 lignes/);
});
