/**
 * Preuve de volume contre PostgreSQL — DONNÉES SYNTHÉTIQUES uniquement.
 *
 * Charge un historique synthétique (exports complets quotidiens) dans une base PostgreSQL
 * JETABLE où les migrations sont appliquées (supabase/tests/local/run_sql_tests.sh), puis :
 *  1. compare le carnet reconstitué à partir de la fonction SQL reservation_events_engine_window
 *     avec celui calculé sur l'historique brut complet (doit être identique) ;
 *  2. mesure le temps de la fonction, la taille de sa réponse, et ce que l'ancienne lecture
 *     aurait dû lire (et ce qu'elle lisait réellement sous le plafond de 1 000 lignes).
 *
 * Usage (jamais contre une base réelle : l'hôtel de test est créé puis supprimé) :
 *   sudo -u postgres env PGHOST=/var/run/postgresql npx tsx scripts/perf/reservationWindowVolume.ts [réservations] [exports]
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  buildReservationSourceReport, deriveReservationSnapshots, summarizeReservationPerformance, type ReservationEventRow,
} from "../../supabase/functions/revenue-api/_shared/importedData.ts";
import { parseReservationWindowPayload } from "../../supabase/functions/revenue-api/_shared/reservationWindow.ts";
import { generateSyntheticReservationHistory, SYNTHETIC_ROOM_TYPES } from "../../src/domain/syntheticReservationHistory.ts";

const DB = process.env.FLOWTYM_TEST_DB ?? "flowtym_sql_tests";
const RESERVATIONS = Number(process.argv[2] ?? 6000);
const EXPORTS = Number(process.argv[3] ?? 30);
const FIRST_EXPORT = "2027-01-01T06:00:00.000Z";
const AS_OF = new Date(Date.parse(FIRST_EXPORT) + (EXPORTS - 1) * 86_400_000 + 6 * 3600_000).toISOString();
const START = AS_OF.slice(0, 10);
const END = new Date(Date.parse(START) + 179 * 86_400_000).toISOString().slice(0, 10); // horizon maximum du moteur (180 j)
const SINCE = new Date(Date.parse(AS_OF) - (7 * 24 + 48) * 3600_000).toISOString(); // fenêtre pickup J-7 + 48 h

const psql = (sql: string) => execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-At", "-d", DB, "-c", sql], { encoding: "utf8", maxBuffer: 1 << 30 }).trim();
const psqlFile = (file: string) => execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-q", "-At", "-d", DB, "-f", file], { encoding: "utf8", maxBuffer: 1 << 30 }).trim();
const dates = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(from + "T00:00:00Z"); t <= Date.parse(to + "T00:00:00Z"); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

const dir = mkdtempSync(join(tmpdir(), "flowtym-synth-"));
const t0 = Date.now();
const history = generateSyntheticReservationHistory({ reservations: RESERVATIONS, exports: EXPORTS, firstExportAt: FIRST_EXPORT, horizonDays: 200, seed: 11 });
console.log(`SYNTHÉTIQUE : ${history.length.toLocaleString("fr-FR")} observations (${RESERVATIONS} réservations × ${EXPORTS} exports complets) générées en ${Date.now() - t0} ms`);

const ids = JSON.parse(psql(`
  with o as (insert into public.organizations(name, slug) values ('SYNTH volume', 'synth-volume-' || replace(gen_random_uuid()::text,'-','')) returning id),
  h as (insert into public.hotels(organization_id, name, city, country) select id, 'SYNTH Hôtel volume', 'Paris', 'FR' from o returning id, organization_id)
  select json_build_object('org', organization_id, 'hotel', id) from h;`));
const roomTypeIds: Record<string, string> = {};
for (const code of SYNTHETIC_ROOM_TYPES) {
  roomTypeIds[code] = psql(`insert into public.hotel_room_types(organization_id, hotel_id, code, name) values ('${ids.org}', '${ids.hotel}', '${code}', '${code}') returning id;`);
}

try {
  const csv = join(dir, "events.csv");
  const esc = (v: unknown) => v === null || v === undefined ? "" : `"${String(v).replace(/"/g, '""')}"`;
  writeFileSync(csv, history.map((e) => [ids.org, ids.hotel, e.source_system, e.reservation_key, e.external_reservation_id, e.channel_reference, e.status,
    e.booked_at, e.source_updated_at, e.cancelled_at, e.arrival_date, e.departure_date, e.rooms_count,
    e.room_type_id ? roomTypeIds[e.room_type_id] : null, e.room_revenue, e.revenue_basis, e.currency, e.channel, e.segment, e.observed_at].map(esc).join(",")).join("\n"));
  const t1 = Date.now();
  psql(`\\copy public.hotel_reservation_events(organization_id,hotel_id,source_system,reservation_key,external_reservation_id,channel_reference,status,booked_at,source_updated_at,cancelled_at,arrival_date,departure_date,rooms_count,room_type_id,room_revenue,revenue_basis,currency,channel,segment,observed_at) from '${csv}' with (format csv)`);
  psql("analyze public.hotel_reservation_events;");
  console.log(`Chargement PostgreSQL : ${Date.now() - t1} ms`);

  const oldWouldRead = Number(psql(`select count(*) from public.hotel_reservation_events where hotel_id='${ids.hotel}' and arrival_date <= '${END}' and departure_date > '${START}' and observed_at <= '${AS_OF}'`));
  console.log(`Ancienne lecture (séjours qui touchent ${START}..${END}) : ${oldWouldRead.toLocaleString("fr-FR")} observations à lire ; avec le réglage Supabase par défaut (Max rows = 1 000) elle en recevait 1 000, sans erreur, et le contrôle « >= 10 000 » ne se déclenchait jamais.`);

  // Historique brut complet de l'hôtel (référence), relu depuis la base pour comparer ce qui est réellement stocké.
  const rawFile = join(dir, "raw.json");
  writeFileSync(join(dir, "raw.sql"), `\\o ${rawFile}\nselect coalesce(json_agg(json_build_object('source_system',source_system,'reservation_key',reservation_key,'external_reservation_id',external_reservation_id,'channel_reference',channel_reference,'status',status,'booked_at',booked_at,'source_updated_at',source_updated_at,'cancelled_at',cancelled_at,'arrival_date',arrival_date,'departure_date',departure_date,'rooms_count',rooms_count,'room_type_id',room_type_id,'room_revenue',room_revenue,'revenue_basis',revenue_basis,'currency',currency,'channel',channel,'segment',segment,'observed_at',observed_at,'created_at',created_at)),'[]') from public.hotel_reservation_events where hotel_id='${ids.hotel}';\n`);
  psqlFile(join(dir, "raw.sql"));
  const raw = JSON.parse(readFileSync(rawFile, "utf8")) as ReservationEventRow[];
  assert.equal(raw.length, history.length);

  const rtIds = Object.values(roomTypeIds);
  for (const since of [SINCE, null]) {
    const outFile = join(dir, `window-${since ? "since" : "all"}.json`);
    writeFileSync(join(dir, "w.sql"), `\\timing on\n\\o ${outFile}\nselect public.reservation_events_engine_window('${ids.hotel}', '${START}', '${END}', '${AS_OF}', ${since ? `'${since}'` : "null"});\n`);
    const timing = psqlFile(join(dir, "w.sql")).match(/Time: ([\d.,]+) ms/)?.[1];
    const text = readFileSync(outFile, "utf8");
    const parsed = parseReservationWindowPayload(JSON.parse(text));
    assert.ok(parsed.ok, "réponse SQL invalide");
    const window = (parsed as any).window;
    const opts = { asOf: AS_OF, referenceSource: "topsys", dates: dates(START, END), roomTypeIds: rtIds, hotelCurrency: "EUR", sinceIso: since };
    const ta = Date.now();
    const fromRaw = deriveReservationSnapshots(raw, opts);
    const tb = Date.now();
    const fromWindow = deriveReservationSnapshots(window.events, { ...opts, exports: window.exports });
    const tc = Date.now();
    assert.deepEqual(fromWindow.rows, fromRaw.rows);
    assert.deepEqual(fromWindow.exportsUsed, fromRaw.exportsUsed);
    const keys = new Set(raw.filter((e) => e.observed_at <= AS_OF && e.arrival_date <= END && e.departure_date > START).map((e) => `${e.source_system}|${e.reservation_key}`));
    const touching = raw.filter((e) => keys.has(`${e.source_system}|${e.reservation_key}`));
    assert.deepEqual(buildReservationSourceReport(window.events, AS_OF, null, window.sourceStats), buildReservationSourceReport(touching, AS_OF, null));
    console.log(`since=${since ?? "tout l'historique"} : fonction SQL ${timing} ms, réponse ${(text.length / 1e6).toFixed(2)} Mo, ` +
      `${window.events.length.toLocaleString("fr-FR")} observations transmises (${window.counts.baseline} états initiaux + ${window.counts.changes} changements) ` +
      `sur ${window.counts.observationsScanned.toLocaleString("fr-FR")} parcourues, ${window.exports.length} exports. ` +
      `Carnet : ${fromRaw.rows.length.toLocaleString("fr-FR")} lignes IDENTIQUES (brut ${tb - ta} ms, compact ${tc - tb} ms).`);
  }

  // État courant seul (performance-summary).
  const curFile = join(dir, "current.json");
  writeFileSync(join(dir, "c.sql"), `\\timing on\n\\o ${curFile}\nselect public.reservation_events_engine_window('${ids.hotel}', '${START}', '${END}', '${AS_OF}', '${AS_OF}');\n`);
  const curTiming = psqlFile(join(dir, "c.sql")).match(/Time: ([\d.,]+) ms/)?.[1];
  const cur = (parseReservationWindowPayload(JSON.parse(readFileSync(curFile, "utf8"))) as any).window;
  const keys = new Set(raw.filter((e) => e.observed_at <= AS_OF && e.arrival_date <= END && e.departure_date > START).map((e) => `${e.source_system}|${e.reservation_key}`));
  const touching = raw.filter((e) => keys.has(`${e.source_system}|${e.reservation_key}`));
  const perfOpts = { asOf: AS_OF, startDate: START, endDate: END, configuredReference: null, hotelRoomCount: 120, hotelCurrency: "EUR" };
  assert.deepEqual(summarizeReservationPerformance(cur.events, perfOpts), summarizeReservationPerformance(touching, perfOpts));
  console.log(`since=asOf (indicateurs) : fonction SQL ${curTiming} ms, ${cur.events.length.toLocaleString("fr-FR")} réservations, indicateurs IDENTIQUES à l'historique brut.`);
  console.log("RESERVATION_WINDOW_VOLUME_OK");
} finally {
  if (process.env.FLOWTYM_KEEP === "1") console.log(`Hôtel de test conservé : ${ids.hotel} (FLOWTYM_KEEP=1)`);
  else psql(`delete from public.hotels where id='${ids.hotel}'; delete from public.organizations where id='${ids.org}';`);
}
