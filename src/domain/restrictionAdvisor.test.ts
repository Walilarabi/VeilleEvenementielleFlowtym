/**
 * Propositions de restriction (durée de séjour / conditions) — jeu entièrement fictif.
 * Le profil « 7 nuits annulées à J-3 » reproduit la FORME du constat réel du 11/12/2026,
 * pas ses chiffres.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { adviseStayRestrictions, wilson, type AdvisorBookingRow } from "../../supabase/functions/revenue-api/_shared/restrictionAdvisor";

const ASOF = "2026-12-11T22:00:00Z";
let n = 0;
function booking(arrival: string, los: number, opts: { cancelledDaysBefore?: number; bookedDaysBefore?: number; channel?: string; status?: string } = {}): AdvisorBookingRow {
  const arr = Date.parse(`${arrival}T00:00:00Z`);
  const dep = new Date(arr + los * 86_400_000).toISOString().slice(0, 10);
  const cancelled = opts.cancelledDaysBefore !== undefined;
  return {
    reservation_key: `R${++n}`,
    status: opts.status ?? (cancelled ? "cancelled" : "confirmed"),
    booked_at: new Date(arr - (opts.bookedDaysBefore ?? 30) * 86_400_000).toISOString(),
    cancelled_at: cancelled ? new Date(arr - opts.cancelledDaysBefore! * 86_400_000 + 3_600_000).toISOString() : null,
    arrival_date: arrival,
    departure_date: dep,
    rooms_count: 1,
    channel: opts.channel ?? "OTA A",
  };
}
const day = (i: number) => new Date(Date.parse("2026-10-01T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);

function dataset(): AdvisorBookingRow[] {
  const rows: AdvisorBookingRow[] = [];
  for (let i = 0; i < 60; i++) {
    // 7 nuits : 2 sur 3 annulées à J-3 ; canaux variés (le déplacement entre canaux est le cas réel).
    rows.push(booking(day(i), 7, i % 3 === 2 ? { channel: i % 2 ? "OTA A" : "Grossiste B" } : { cancelledDaysBefore: 3, channel: i % 2 ? "OTA A" : "Grossiste B" }));
    // 8 nuits : même profil, un peu moins marqué.
    if (i % 2 === 0) rows.push(booking(day(i), 8, i % 4 === 0 ? { cancelledDaysBefore: 2 } : {}));
    // Courts séjours : 1 sur 12 annulée tard, et des annulations précoces (hors population jugée).
    rows.push(booking(day(i), 1 + (i % 3), i % 12 === 0 ? { cancelledDaysBefore: 1 } : {}));
    rows.push(booking(day(i), 2, { cancelledDaysBefore: 20 }));
    rows.push(booking(day(i), 4 + (i % 3), i % 10 === 0 ? { cancelledDaysBefore: 2 } : {}));
  }
  // Carnet à venir : 5 séjours de 7 nuits, 10 courts.
  for (let i = 0; i < 5; i++) rows.push(booking("2027-01-1" + i, 7, { bookedDaysBefore: 45 }));
  for (let i = 0; i < 10; i++) rows.push(booking("2027-01-1" + (i % 9), 2, { bookedDaysBefore: 45 }));
  return rows;
}

test("intervalle de Wilson : bornes connues", () => {
  const ci = wilson(10, 100)!;
  assert.ok(Math.abs(ci.low - 0.0552) < 0.001 && Math.abs(ci.high - 0.1744) < 0.001);
  assert.equal(wilson(0, 0), null);
});

test("un profil de durée qui s'annule massivement à J-3 donne UNE proposition ciblée, chiffrée, à valider", () => {
  const advice = adviseStayRestrictions(dataset(), { asOf: ASOF });
  assert.equal(advice.proposals.length, 1);
  const p = advice.proposals[0];
  assert.equal(p.minNights, 7);
  assert.equal(p.maxNights, null, "règle « 7 nuits et plus » : 7 et 8 nuits sont tous deux significatifs");
  assert.equal(p.status, "proposal");
  assert.equal(p.requiresHumanValidation, true);
  assert.equal(p.sentExternally, false);
  assert.ok(p.evidence.rate > 0.5 && p.evidence.restRate < 0.15);
  assert.ok(p.evidence.interval[0] > p.evidence.restInterval[1]);
  assert.ok(p.evidence.shareOfLateCancellations > 0.7);
  assert.ok(p.evidence.shareOfHonouredStaysAffected > 0 && p.evidence.shareOfHonouredStaysAffected < 0.4);
  assert.equal(p.evidence.activeFutureBookingsInProfile, 5);
  assert.match(p.explanation, /rien n'est appliqué ni envoyé/);
  assert.ok(p.risks.some((r) => r.includes("vrais clients")));
  assert.ok(p.options.some((o) => o.includes("durée maximale de séjour de 6 nuits")));
});

test("les annulations précoces et les réservations faites dans la fenêtre tardive ne sont pas jugées", () => {
  const rows = [booking(day(1), 2, { cancelledDaysBefore: 20 }), booking(day(1), 2, { bookedDaysBefore: 2 })];
  assert.equal(adviseStayRestrictions(rows, { asOf: ASOF }).judgedBookings, 0);
});

test("pas de différence significative : aucune proposition (pas de restriction par défaut)", () => {
  const rows: AdvisorBookingRow[] = [];
  for (let i = 0; i < 80; i++) rows.push(booking(day(i), 1 + (i % 8), i % 9 === 0 ? { cancelledDaysBefore: 2 } : {}));
  const advice = adviseStayRestrictions(rows, { asOf: ASOF });
  assert.equal(advice.proposals.length, 0);
});

test("petit échantillon : un profil très marqué mais sous le seuil n'est pas proposé, et c'est dit", () => {
  const rows: AdvisorBookingRow[] = [];
  for (let i = 0; i < 10; i++) rows.push(booking(day(i), 7, { cancelledDaysBefore: 3 }));
  for (let i = 0; i < 40; i++) rows.push(booking(day(i), 2));
  const advice = adviseStayRestrictions(rows, { asOf: ASOF });
  assert.equal(advice.proposals.length, 0);
  assert.ok(advice.warnings.some((w) => w.startsWith("Échantillon court")));
});

test("le canal est rapporté pour information, jamais proposé à la fermeture", () => {
  const advice = adviseStayRestrictions(dataset(), { asOf: ASOF });
  assert.ok(advice.profiles.some((p) => p.kind === "channel"));
  assert.ok(advice.proposals.every((p) => p.id.startsWith("stay_conditions_los_")));
});

test("aucune arrivée passée : rien à juger, avertissement explicite", () => {
  const advice = adviseStayRestrictions([booking("2027-02-01", 7)], { asOf: ASOF });
  assert.equal(advice.proposals.length, 0);
  assert.ok(advice.warnings[0].includes("Aucune arrivée passée"));
});
