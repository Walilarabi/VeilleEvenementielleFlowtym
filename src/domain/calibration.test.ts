/** Outils de calibration (courbe de montée en charge, fichiers de backtest) — jeu fictif. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { backtestFilesFromReservations, derivePaceCurve, otbAt, type CalibrationBookingRow } from "../../supabase/functions/revenue-api/_shared/calibration";

const iso = (date: string, daysBefore: number) => new Date(Date.parse(`${date}T00:00:00Z`) - daysBefore * 86_400_000 + 3_600_000).toISOString();
const next = (date: string, n = 1) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let k = 0;
const b = (arrival: string, bookedDaysBefore: number, over: Partial<CalibrationBookingRow> = {}): CalibrationBookingRow => ({
  reservation_key: `R${++k}`, status: "confirmed", booked_at: iso(arrival, bookedDaysBefore), cancelled_at: null,
  arrival_date: arrival, departure_date: next(arrival), rooms_count: 1, room_type_code: "STD", ...over,
});

test("carnet reconstitué à un instant passé : réservations futures et annulations déjà faites exclues", () => {
  const rows = [b("2026-06-20", 30), b("2026-06-20", 5), b("2026-06-20", 40, { status: "cancelled", cancelled_at: iso("2026-06-20", 10) })];
  const at = (d: number) => otbAt(rows, "2026-06-20", Date.parse("2026-06-20T00:00:00Z") - d * 86_400_000);
  assert.equal(at(35), 1, "J-35 : seule la réservation faite à J-40 existe");
  assert.equal(at(20), 2, "J-20 : J-40 (pas encore annulée) + J-30");
  assert.equal(at(7), 1, "J-7 : annulée à J-10, J-5 pas encore faite");
  assert.equal(at(0), 2);
  assert.equal(otbAt(rows, "2026-06-21", Date.parse("2026-06-25T00:00:00Z")), 0, "nuit de départ exclue");
});

test("courbe de montée en charge : médiane par délai, monotone, échelle proposée, avertissements", () => {
  // 120 nuits, capacité 10 : 2 chambres réservées à J-60, 3 à J-14, 3 à J-2 (8 = 80 % final).
  const rows: CalibrationBookingRow[] = [];
  let night = "2026-01-01";
  for (let i = 0; i < 120; i++, night = next(night)) {
    for (let j = 0; j < 2; j++) rows.push(b(night, 60));
    for (let j = 0; j < 3; j++) rows.push(b(night, 14));
    for (let j = 0; j < 3 - (i % 2); j++) rows.push(b(night, 2)); // dispersion : 7 ou 8 chambres
  }
  const report = derivePaceCurve(rows, { asOf: "2026-06-01T08:00:00Z", from: "2026-01-01", to: "2026-04-30", capacity: 10, leads: [0, 2, 7, 14, 30, 60, 90] });
  assert.equal(report.nights, 120);
  const at = (lead: number) => report.curve.find((c) => c.leadDays === lead)!;
  assert.equal(at(90).medianPct, 0);
  assert.equal(at(30).medianPct, 20);
  assert.equal(at(7).medianPct, 50);
  assert.equal(at(0).meanPct, 75);
  assert.ok(at(0).sdPct > 0);
  assert.deepEqual(report.suggestedPaceCurve.map((p) => p.expected_occupancy_pct), [75, 50, 50, 20, 20, 0, 0]);
  assert.ok(report.suggestedPaceScalePoints! > 0);
  assert.ok(report.warnings.some((w) => w.includes("No-show non observé")));
  assert.ok(report.warnings.some((w) => w.includes("ne remonte pas à J-90")));
});

test("nuits futures jamais incluses dans la courbe (pas de lecture du futur)", () => {
  const rows = [b("2026-06-20", 3)];
  const report = derivePaceCurve(rows, { asOf: "2026-06-10T08:00:00Z", from: "2026-06-01", to: "2026-06-30", capacity: 10 });
  assert.equal(report.nightsTo, "2026-06-09");
});

test("fichiers de backtest : photos quotidiennes jusqu'à asOf seulement, réalisé des nuits passées", () => {
  const rows = [b("2026-06-20", 3), b("2026-06-21", 1)];
  const files = backtestFilesFromReservations(rows, { asOf: "2026-06-21T08:00:00Z", from: "2026-06-20", to: "2026-06-21", roomTypeCodes: ["STD"], horizonDays: 5 });
  const otbLines = files.otb.trim().split("\n");
  assert.equal(otbLines[0], "room_type_code,stay_date,snapshot_at,rooms_otb,revenue_otb");
  assert.ok(otbLines.includes("STD,2026-06-20,2026-06-17T06:00:00.000Z,1,"));
  assert.ok(otbLines.includes("STD,2026-06-20,2026-06-16T06:00:00.000Z,0,"));
  assert.ok(!otbLines.some((l) => l.includes("2026-06-22T")), "aucune photo après asOf");
  assert.deepEqual(files.actuals.trim().split("\n").slice(1), ["STD,2026-06-20,1,"], "la nuit du 21 n'est pas terminée");
});
