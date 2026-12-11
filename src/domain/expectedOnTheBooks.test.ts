// Tests du carnet « attendu » (réservations pondérées par leur probabilité d'aller jusqu'à l'arrivée).
// JEU ENTIÈREMENT SYNTHÉTIQUE : canaux, références et dates inventés pour les tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeExpectedOnTheBooks,
  observedSurvival,
  probabilityToArrive,
  type BucketSurvival,
  type ExpectedBookingRow,
} from "../../supabase/functions/revenue-api/_shared/expectedOnTheBooks";

const AS_OF = "2027-03-10T12:00:00.000Z";
const iso = (date: string, hoursBefore: number) => new Date(Date.parse(`${date}T00:00:00Z`) - hoursBefore * 3_600_000).toISOString();
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let seq = 0;
function booking(channel: string, arrival: string, opts: { bookedDaysBefore: number; cancelDaysBefore?: number; nights?: number; rooms?: number }): ExpectedBookingRow {
  seq += 1;
  return {
    reservation_key: `FICTIF-${seq}#1`,
    status: opts.cancelDaysBefore === undefined ? "confirmed" : "cancelled",
    booked_at: iso(arrival, opts.bookedDaysBefore * 24),
    cancelled_at: opts.cancelDaysBefore === undefined ? null : iso(arrival, opts.cancelDaysBefore * 24),
    arrival_date: arrival,
    departure_date: addDays(arrival, opts.nights ?? 1),
    rooms_count: opts.rooms ?? 1,
    channel,
  };
}

/** 40 réservations « Grossiste A » arrivées le 10/03, dont 30 annulées à J-2,5. */
function wholesalerHistory(): ExpectedBookingRow[] {
  const rows: ExpectedBookingRow[] = [];
  for (let i = 0; i < 40; i++) rows.push(booking("Grossiste A", "2027-03-10", { bookedDaysBefore: 10, cancelDaysBefore: i < 30 ? 2.5 : undefined }));
  return rows;
}

test("survie par tranche : annulations à J-3 mesurées sur le canal, tranches pleines seulement", () => {
  const r = computeExpectedOnTheBooks(wholesalerHistory(), { asOf: AS_OF, startDate: "2027-03-10", endDate: "2027-03-20" });
  const a = r.channels.find((c) => c.channel === "Grossiste A")!;
  const b23 = a.buckets.find((b) => b.fromDays === 2)!;
  assert.equal(b23.exposedRooms, 40);
  assert.equal(b23.cancelledRooms, 30);
  assert.equal(b23.survival, 0.25);
  assert.equal(b23.basis, "channel");
  // Avant J-3 : aucune annulation, 40 exposées.
  const b47 = a.buckets.find((b) => b.fromDays === 4)!;
  assert.equal(b47.survival, 1);
  // Après J-2 : il ne reste que 10 réservations exposées (< 20) : ni canal, ni tous canaux.
  const b12 = a.buckets.find((b) => b.fromDays === 1)!;
  assert.equal(b12.exposedRooms, 10);
  assert.equal(b12.basis, "unknown");
  assert.equal(b12.survival, null);
});

test("réservation encore loin de l'arrivée : tranche non entièrement observée, pas exposée (censure)", () => {
  const rows = [...wholesalerHistory(), booking("Grossiste A", "2027-04-30", { bookedDaysBefore: 60, cancelDaysBefore: 50 })];
  const r = computeExpectedOnTheBooks(rows, { asOf: AS_OF, startDate: "2027-03-10", endDate: "2027-05-01" });
  const a = r.channels.find((c) => c.channel === "Grossiste A")!;
  // Arrivée le 30/04 (J-50,5 aujourd'hui) : seules les tranches au-delà de J-50 pourraient la
  // compter, et elles exigent d'être finies (il reste ≤ 30 j ou ≤ 60 j…). [30, 60[ n'est pas finie.
  assert.equal(a.buckets.find((b) => b.fromDays === 30)!.exposedRooms, 0);
});

test("canal trop petit : la tranche reprend la survie tous canaux, signalée « pooled »", () => {
  const rows = [
    ...wholesalerHistory(),
    ...Array.from({ length: 5 }, () => booking("Site direct", "2027-03-10", { bookedDaysBefore: 10 })),
  ];
  const r = computeExpectedOnTheBooks(rows, { asOf: AS_OF, startDate: "2027-03-10", endDate: "2027-03-20" });
  const direct = r.channels.find((c) => c.channel === "Site direct")!;
  const b23 = direct.buckets.find((b) => b.fromDays === 2)!;
  assert.equal(b23.exposedRooms, 5);
  assert.equal(b23.basis, "pooled");
  assert.equal(b23.survival, 1 - 30 / 45);
});

test("probabilité : produit des tranches restantes, tranche en cours au prorata ; tranche inconnue = rien de retiré mais signalée", () => {
  const buckets: BucketSurvival[] = [
    { fromDays: 0, toDays: 1, exposedRooms: 0, cancelledRooms: 0, survival: null, basis: "unknown" },
    { fromDays: 1, toDays: 2, exposedRooms: 50, cancelledRooms: 0, survival: 1, basis: "channel" },
    { fromDays: 2, toDays: 3, exposedRooms: 40, cancelledRooms: 30, survival: 0.25, basis: "channel" },
    { fromDays: 3, toDays: 4, exposedRooms: 40, cancelledRooms: 4, survival: 0.9, basis: "channel" },
  ];
  // J-3,5 : moitié de [3,4[ puis [2,3[ entière, [1,2[, et [0,1[ inconnue.
  const r = observedSurvival(buckets, 3.5);
  assert.ok(Math.abs(r.probability - Math.sqrt(0.9) * 0.25) < 1e-12);
  assert.equal(r.crossesUnknown, true);
  assert.equal(probabilityToArrive(buckets, 3.5), null);
  // À J-0,5 seule la tranche inconnue reste : rien n'est retiré.
  assert.deepEqual(observedSurvival(buckets, 0.5), { probability: 1, crossesUnknown: true });
  // Le jour d'arrivée passé (délai 0) : certitude.
  assert.equal(observedSurvival(buckets, 0).probability, 1);
});

test("carnet brut et attendu par nuit : annulées exclues du brut, nuit de départ exclue, attendu ≤ brut", () => {
  const future = [
    booking("Grossiste A", "2027-03-15", { bookedDaysBefore: 20, nights: 2, rooms: 3 }),
    booking("Grossiste A", "2027-03-15", { bookedDaysBefore: 20, cancelDaysBefore: 10 }),
  ];
  const r = computeExpectedOnTheBooks([...wholesalerHistory(), ...future], { asOf: AS_OF, startDate: "2027-03-14", endDate: "2027-03-17" });
  const n = Object.fromEntries(r.nights.map((x) => [x.stayDate, x]));
  assert.equal(n["2027-03-14"].rawRoomsOtb, 0);
  assert.equal(n["2027-03-15"].rawRoomsOtb, 3);
  assert.equal(n["2027-03-16"].rawRoomsOtb, 3);
  assert.equal(n["2027-03-17"].rawRoomsOtb, 0);
  // J-4,5 : moitié de [4,7[ (survie 1) puis [3,4[ (1), [2,3[ (0,25), [1,2[ et [0,1[ inconnues.
  assert.equal(n["2027-03-15"].expectedRoomsOtb, 0.8); // 3 × 0,25 = 0,75 arrondi au dixième
  assert.equal(n["2027-03-15"].roomsWithUnestimatedSlices, 3);
  for (const x of r.nights) assert.ok(x.expectedRoomsOtb <= x.rawRoomsOtb);
  const ch = r.channelSummary.find((c) => c.channel === "Grossiste A")!;
  assert.equal(ch.rawRoomNights, 6);
  assert.equal(ch.expectedRoomNights, 1.5);
});

test("avertissements : pas d'arrivée passée, tranches sans estimation nommées", () => {
  const r = computeExpectedOnTheBooks(wholesalerHistory(), { asOf: AS_OF, startDate: "2027-03-10", endDate: "2027-03-12" });
  assert.match(r.warnings.join(" "), /Aucune arrivée passée/);
  assert.match(r.warnings.join(" "), /J-1 à J-0/);
  const withPast = computeExpectedOnTheBooks([...wholesalerHistory(), booking("Grossiste A", "2027-02-01", { bookedDaysBefore: 30 })], { asOf: AS_OF, startDate: "2027-03-10", endDate: "2027-03-12" });
  assert.doesNotMatch(withPast.warnings.join(" "), /Aucune arrivée passée/);
});

test("réservation annulée sans date d'annulation : ignorée pour les taux (inexploitable), jamais comptée active", () => {
  const rows = [...wholesalerHistory(), { ...booking("Grossiste A", "2027-03-10", { bookedDaysBefore: 10 }), status: "cancelled", cancelled_at: null }];
  const r = computeExpectedOnTheBooks(rows, { asOf: AS_OF, startDate: "2027-03-10", endDate: "2027-03-10" });
  assert.equal(r.channels[0].buckets.find((b) => b.fromDays === 2)!.exposedRooms, 40);
  assert.equal(r.nights[0].rawRoomsOtb, 10);
});

test("résumé : source de référence si configurée, sinon source la plus fournie signalée partielle ; nuits passées exclues", async () => {
  const { summarizeExpectedOnTheBooks } = await import("../../supabase/functions/revenue-api/_shared/expectedOnTheBooks");
  const rows = [
    ...wholesalerHistory().map((r) => ({ ...r, source_system: "dedge" })),
    { ...booking("Réception", "2027-03-12", { bookedDaysBefore: 3 }), source_system: "pms_fictif" },
  ];
  const partial = summarizeExpectedOnTheBooks(rows, { asOf: AS_OF, startDate: "2027-03-01", endDate: "2027-03-12", referenceSource: null });
  assert.equal(partial.status, "available");
  assert.equal(partial.sourceSystem, "dedge");
  assert.equal(partial.perimeter, "partial_source");
  assert.equal(partial.result!.nights[0].stayDate, "2027-03-10");
  const ref = summarizeExpectedOnTheBooks(rows, { asOf: AS_OF, startDate: "2027-03-01", endDate: "2027-03-12", referenceSource: "pms_fictif" });
  assert.equal(ref.perimeter, "reference");
  assert.equal(ref.result!.nights.find((n) => n.stayDate === "2027-03-12")!.rawRoomsOtb, 1);
  assert.equal(summarizeExpectedOnTheBooks(rows, { asOf: AS_OF, startDate: "2027-03-01", endDate: "2027-03-05", referenceSource: null }).status, "no_future_nights");
});
