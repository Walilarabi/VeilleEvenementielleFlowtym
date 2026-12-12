/**
 * Préparation de la calibration à partir d'une liste de réservations ANONYMISÉE avec séjours passés.
 *
 *   npx tsx scripts/calibration/prepare.ts --reservations backtest-data/hotel/reservations.csv \
 *     --capacity 45 --room-types "STD:30,SUP:15" --as-of 2027-01-15T08:00:00Z --from 2026-01-01 --to 2026-12-31 \
 *     --out backtest-data/hotel
 *
 * reservations.csv (virgules, en-tête obligatoire, AUCUNE donnée nominative) :
 *   reservation_key,status,booked_at,cancelled_at,arrival_date,departure_date,rooms_count,channel,room_type_code
 *   status : confirmed | checked_out | cancelled ; dates ISO.
 *
 * Écrit dans --out (dossier ignoré par git, dépôt public) :
 *   pace_curve.json          courbe de montée en charge observée + proposition de paramètres
 *   cancellation_curves.json taux de survie par canal et délai (carnet attendu)
 *   restriction_advice.json  profils de durée qui s'annulent tard (propositions à valider)
 *   room_types.csv, otb.csv, actuals.csv  entrées de scripts/backtest.ts (rates.csv et config.json restent à fournir)
 * Protocole : docs/RECOMMENDATION_ENGINE.md §13.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { backtestFilesFromReservations, derivePaceCurve } from "../../supabase/functions/revenue-api/_shared/calibration.ts";
import { computeExpectedOnTheBooks } from "../../supabase/functions/revenue-api/_shared/expectedOnTheBooks.ts";
import { adviseStayRestrictions } from "../../supabase/functions/revenue-api/_shared/restrictionAdvisor.ts";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`--${name} requis`);
  return process.argv[i + 1];
};

const [header, ...lines] = readFileSync(arg("reservations"), "utf8").trim().split(/\r?\n/);
const cols = header.split(",").map((c) => c.trim());
const forbidden = cols.filter((c) => /name|nom|mail|phone|tel|adresse|address/i.test(c));
if (forbidden.length) throw new Error(`Colonnes nominatives refusées : ${forbidden.join(", ")}. Anonymiser l'export avant.`);
const rows = lines.filter(Boolean).map((line) => {
  const v = line.split(",");
  const o = Object.fromEntries(cols.map((c, i) => [c, (v[i] ?? "").trim()])) as Record<string, string>;
  return { ...o, cancelled_at: o.cancelled_at || null, booked_at: o.booked_at || null, rooms_count: o.rooms_count || "1" } as any;
});

const asOf = arg("as-of"), from = arg("from"), to = arg("to"), out = arg("out");
const capacity = Number(arg("capacity"));
const roomTypes = arg("room-types").split(",").map((s) => { const [code, n] = s.split(":"); return { code, rooms: Number(n) }; });
mkdirSync(out, { recursive: true });

const pace = derivePaceCurve(rows, { asOf, from, to, capacity });
const weekend = derivePaceCurve(rows, { asOf, from, to, capacity, weekdays: [5, 6] });
const weekday = derivePaceCurve(rows, { asOf, from, to, capacity, weekdays: [0, 1, 2, 3, 4] });
writeFileSync(join(out, "pace_curve.json"), JSON.stringify({ all: pace, fridaySaturdayNights: weekend, sundayToThursdayNights: weekday }, null, 2));
const expected = computeExpectedOnTheBooks(rows, { asOf, startDate: asOf.slice(0, 10), endDate: asOf.slice(0, 10) });
writeFileSync(join(out, "cancellation_curves.json"), JSON.stringify({ pooled: expected.pooled, channels: expected.channels, warnings: expected.warnings }, null, 2));
writeFileSync(join(out, "restriction_advice.json"), JSON.stringify(adviseStayRestrictions(rows, { asOf }), null, 2));
writeFileSync(join(out, "room_types.csv"), "code,name,rooms_count\n" + roomTypes.map((r) => `${r.code},${r.code},${r.rooms}`).join("\n") + "\n");
const files = backtestFilesFromReservations(rows, { asOf, from, to, roomTypeCodes: roomTypes.map((r) => r.code) });
writeFileSync(join(out, "otb.csv"), files.otb);
writeFileSync(join(out, "actuals.csv"), files.actuals);
console.log(JSON.stringify({ nights: pace.nights, suggestedPaceCurve: pace.suggestedPaceCurve, suggestedPaceScalePoints: pace.suggestedPaceScalePoints, warnings: pace.warnings }, null, 2));
