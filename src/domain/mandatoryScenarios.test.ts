/**
 * Les 25 scénarios obligatoires du brief (section 21), exécutés un par un.
 *
 * JEU ENTIÈREMENT SYNTHÉTIQUE : hôtel fictif, tarifs et réservations inventés.
 * Chaque test porte le numéro du scénario. Quand un scénario est déjà couvert en
 * profondeur ailleurs, ce fichier en exécute une version courte et le fichier de
 * référence est cité ; la correspondance complète est dans docs/TEST_REPORT.md §12.
 * Le scénario 25 (isolation entre hôtels) est prouvé en SQL, sur une vraie base
 * PostgreSQL avec RLS : supabase/tests/multi_hotel_isolation.sql.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  generateRoomTypeRecommendations, parsePricingConfig,
  type CellRecommendation, type CellResult, type EngineInput, type PricingConfig,
} from "../../supabase/functions/revenue-api/_shared/pricingEngine";
import {
  buildReservationSourceReport, chooseReferenceSource, deriveReservationSnapshots, type ReservationEventRow,
} from "../../supabase/functions/revenue-api/_shared/importedData";
import { validateCanonicalBatch } from "../../supabase/functions/revenue-api/_shared/connectivity/canonical";
import { resolveBySourcePriority } from "../../supabase/functions/revenue-api/_shared/connectivity/sourcePriority";
import { summarizeFeeds, type IngestionJobRow } from "../../supabase/functions/revenue-api/_shared/connectivity/syncStatus";
import { reconcileOnTheBooks, reconcileReservations } from "../../supabase/functions/revenue-api/_shared/connectivity/reconciliation";

// ------------------------------------------------------------------ moteur

const ASOF = "2026-03-10T08:00:00Z";
const NIGHT = "2026-03-12"; // J-2 : occupation brute interprétable (raw_occupancy_max_lead_days = 7)
const baseCfg = {
  base_rate_plan_code: "BAR",
  weights: { occupancy: 40, pickup: 30, event: 10, compset: 10, market_demand: 10 },
  thresholds: { normal: 40, high: 65, exceptional: 85 },
  rate_adjustments_pct: { low: -5, normal: 0, high: 5, exceptional: 10 },
  max_observation_age_hours: 48, max_inventory_age_hours: 48, max_pickup_snapshot_age_hours: 36,
  pickup_window_weights: { "24h": 1, "3d": 1, "7d": 1 },
  pickup_scale_pct_of_capacity: { "24h": 10, "3d": 20, "7d": 30 },
  minimum_sources: 2, minimum_weight_coverage_pct: 50,
  compset_los: 1, compset_pos: 1, minimum_compset_hotels: 3, compset_gap_scale_pct: 20,
  compset_room_type: "standard", compset_rate_plan: "bar", compset_channel: "brand",
  market_demand_source_channel: "brand", market_demand_los: 1, market_demand_guests: 2,
};
const bounds = { floor: 60, ceiling: 600, maxChangePct: 15 };
function cfg(overrides: Record<string, unknown> = {}): PricingConfig {
  const r = parsePricingConfig({ ...baseCfg, ...overrides }, bounds);
  if (!r.ok) throw new Error(r.error);
  return r.config;
}

const STD = { id: "rt-std", code: "STD", name: "Standard", rooms_count: 30 };
const SUP = { id: "rt-sup", code: "SUP", name: "Supérieure", rooms_count: 10 };
const SUI = { id: "rt-sui", code: "SUI", name: "Suite", rooms_count: 5 };

const rate = (rt: { id: string }, amount: number, at = "2026-03-10T06:00:00Z") =>
  ({ room_type_id: rt.id, stay_date: NIGHT, snapshot_at: at, rate_amount: amount, availability_status: "available", source_status: "imported" });
/** Photos du carnet à J-7, J-3, J-1 et aujourd'hui. */
const book = (rt: { id: string }, [d7, d3, d1, d0]: number[]) => [
  ["2026-03-03T07:00:00Z", d7], ["2026-03-07T07:00:00Z", d3], ["2026-03-09T07:00:00Z", d1], ["2026-03-10T07:00:00Z", d0],
].map(([at, rooms]) => ({ room_type_id: rt.id, stay_date: NIGHT, snapshot_at: at as string, source_status: "imported", rooms_otb: rooms as number }));
const comps = (amounts: number[], at = "2026-03-10T05:00:00Z", source_system?: string) =>
  amounts.map((a, i) => ({ stay_date: NIGHT, competitor_id: `c${i}`, rate_amount: a, observed_at: at, source_status: "imported", ...(source_system ? { source_system } : {}) }));

function input(over: Partial<EngineInput> = {}): EngineInput {
  return {
    asOf: ASOF, dates: [NIGHT], currency: "EUR", hotelRoomCount: 30,
    roomTypes: [STD], ratePlan: { id: "rp-bar", code: "BAR", name: "Best Available Rate" },
    rateObservations: [rate(STD, 100)], inventorySnapshots: [], reservationSnapshots: [],
    competitorRates: comps([100, 100, 100]), marketObservations: [], eventImpacts: [],
    allowedSourceStatuses: ["live", "imported"], ...over,
  };
}
const cell = (cells: CellResult[], code = "STD") => cells.find((c) => c.roomType.code === code) as CellRecommendation;
const run = (over: Partial<EngineInput> = {}, c: Record<string, unknown> = {}) => generateRoomTypeRecommendations(input(over), cfg(c));

test("S01 hôtel complet : aucune baisse, hausse bornée à la variation maximale, plus aucune chambre restante", () => {
  const std = cell(run({ reservationSnapshots: book(STD, [22, 26, 29, 30]) }));
  assert.equal(std.occupancyPct, 100);
  assert.equal(std.roomsRemaining, 0);
  assert.equal(std.decision.sufficient, true);
  assert.ok(std.decision.deltaAmount > 0, "un hôtel complet n'est jamais baissé");
  assert.ok(std.decision.deltaPct <= 15, "garde-fou de variation maximale");
});

test("S02 hôtel faiblement occupé : baisse proposée, jamais sous le plancher ni au-delà de la variation maximale", () => {
  const std = cell(run({ reservationSnapshots: book(STD, [4, 4, 4, 4]), competitorRates: comps([85, 88, 90]) }));
  assert.equal(std.decision.demandLevel, "faible");
  assert.ok(std.decision.deltaAmount < 0);
  assert.ok(std.decision.suggestedBar >= 60 && std.decision.deltaPct >= -15);
  const atFloor = cell(run({ rateObservations: [rate(STD, 62)], reservationSnapshots: book(STD, [4, 4, 4, 4]), competitorRates: comps([50, 52, 55]) }));
  assert.equal(atFloor.decision.suggestedBar, 60, "plancher respecté");
});

test("S03 hôtel sans historique : maintien explicite, rien d'inventé, données manquantes listées", () => {
  const std = cell(run({ competitorRates: [] }));
  assert.equal(std.decision.sufficient, false);
  assert.equal(std.decision.suggestedBar, 100);
  assert.equal(std.occupancyPct, null);
  assert.deepEqual(std.pickups, { "24h": null, "3d": null, "7d": null });
  assert.match(std.explanation, /^MAINTENIR/);
  assert.match(std.explanation, /no_fresh_occupancy/);
});

test("S04 forte demande : niveau exceptionnel, hausse plafonnée et motif de plafonnement affiché", () => {
  const std = cell(run({
    reservationSnapshots: book(STD, [18, 23, 26, 28]),
    competitorRates: comps([125, 130, 140]),
    eventImpacts: [{ final_rm_score: 92, start_date: NIGHT, end_date: NIGHT }],
  }, { rate_adjustments_pct: { low: -5, normal: 0, high: 10, exceptional: 25 } }));
  assert.equal(std.decision.demandLevel, "exceptionnel");
  assert.equal(std.decision.suggestedBar, 115);
  assert.match(std.explanation, /bornée par plancher, plafond ou variation maximale/);
});

test("S05 annulations massives : pickup net négatif mesuré, aucune hausse", () => {
  const std = cell(run({ reservationSnapshots: book(STD, [26, 26, 26, 11]) }));
  assert.equal(std.pickups["24h"], -15);
  assert.ok((std.signals.pickup.value ?? 100) < 50);
  assert.ok(std.decision.deltaAmount <= 0);
});

test("S06 hausse rapide des concurrents : visible dans la preuve, mais le moteur ne suit pas mécaniquement", () => {
  const before = run({ reservationSnapshots: book(STD, [15, 15, 15, 15]), competitorRates: comps([100, 100, 100], "2026-03-07T05:00:00Z") });
  const after = run({
    reservationSnapshots: book(STD, [15, 15, 15, 15]),
    competitorRates: [...comps([100, 100, 100], "2026-03-07T05:00:00Z"), ...comps([140, 145, 150])],
  });
  assert.equal(cell(after).compsetMedian, 145, "dernier tarif connu par concurrent");
  assert.equal(cell(after).signals.compset.value, 100);
  assert.equal(cell(before).decision.deltaAmount, 0);
  assert.equal(cell(after).decision.deltaAmount, 0, "+45 % chez les concurrents ne suffit pas sans demande propre");
  assert.ok(cell(after).reasons.some((r) => r.includes("écart +45")));
});

test("S07 baisse soudaine de la demande : marché et pickup en recul font baisser, preuve à l'appui", () => {
  const std = cell(run({
    reservationSnapshots: book(STD, [12, 12, 10, 8]),
    marketObservations: [{ stay_date: NIGHT, observed_at: "2026-03-10T05:00:00Z", demand_index: 10, source_status: "imported" }],
  }));
  assert.ok(std.decision.deltaAmount < 0);
  assert.ok(std.reasons.some((r) => r.startsWith("Indice de demande marché 10/100")));
});

test("S08 événement exceptionnel : le signal événement relève la demande ; non validé, il est ignoré", () => {
  const withEvent = cell(run({ reservationSnapshots: book(STD, [18, 19, 20, 21]), eventImpacts: [{ final_rm_score: 95, start_date: NIGHT, end_date: NIGHT }] }));
  const without = cell(run({ reservationSnapshots: book(STD, [18, 19, 20, 21]) }));
  assert.ok((withEvent.decision.score ?? 0) > (without.decision.score ?? 0));
  assert.ok(withEvent.decision.suggestedBar >= without.decision.suggestedBar);
  // Les exclusions (événement annulé, provisoire, validé après asOf) : src/domain/eventIntelligence.test.ts.
});

test("S09 données de marché indisponibles : le moteur continue sur l'hôtel, signale les manques, ne remplace rien par zéro", () => {
  const std = cell(run({ reservationSnapshots: book(STD, [20, 23, 26, 28]), competitorRates: [] }));
  assert.equal(std.signals.compset.value, null);
  assert.equal(std.signals.compset.missingReason, "no_fresh_competitor_rates");
  assert.equal(std.signals.market_demand.value, null);
  // v3.5 : occupation et pickup viennent du même carnet = une seule famille de sources. Avec
  // minimum_sources = 2, le moteur continue (aucune erreur, signaux calculés) mais MAINTIENT et dit pourquoi.
  assert.equal(std.decision.sufficient, false);
  assert.deepEqual(std.decision.independentFamilies, ["carnet"]);
  assert.match(std.explanation, /1 famille\(s\) indépendante\(s\) \(carnet\) pour 2 requise/);
  assert.match(std.explanation, /Concurrence \(no_fresh_competitor_rates\)/);
  // L'hôtel qui accepte de piloter sur son seul carnet le déclare : minimum_sources = 1.
  const alone = cell(run({ reservationSnapshots: book(STD, [20, 23, 26, 28]), competitorRates: [] }, { minimum_sources: 1 }));
  assert.equal(alone.decision.sufficient, true);
  assert.match(alone.explanation, /manquent : .*concurren/i);
});

test("S10 PMS déconnecté : tarif et carnet périmés ne produisent aucune proposition, le flux est déclaré en retard", () => {
  const stale = "2026-03-07T06:00:00Z"; // 74 h > 48 h
  const cells = run({ rateObservations: [rate(STD, 100, stale)] });
  assert.equal(cells[0].status, "skipped");
  assert.equal((cells[0] as { reason: string }).reason, "stale_base_rate_observation");
  const staleBook = cell(run({ reservationSnapshots: book(STD, [20, 20, 20, 20]).map((r) => ({ ...r, snapshot_at: "2026-03-07T06:00:00Z" })) }));
  assert.equal(staleBook.occupancyPct, null, "un carnet périmé n'est pas une occupation actuelle");
  const feeds = summarizeFeeds([job({ created_at: "2026-03-07T06:00:00Z", finished_at: "2026-03-07T06:00:05Z", metadata: { dataset: "reservations", observedAt: "2026-03-07T05:00:00Z" } })], new Date(ASOF));
  assert.equal(feeds[0].freshness, "late");
  assert.equal(feeds[0].lastSuccessAt, "2026-03-07T06:00:05Z", "la dernière synchronisation réussie reste visible");
});

// ------------------------------------------------------------------ réservations et sources

const E1 = "2026-03-08T07:00:00Z";
const E2 = "2026-03-10T07:00:00Z";
let seq = 0;
function res(over: Partial<ReservationEventRow> & { key?: string } = {}): ReservationEventRow {
  const key = over.key ?? `R${++seq}`;
  return {
    source_system: "topsys", reservation_key: key, external_reservation_id: key, channel_reference: null,
    status: "confirmed", booked_at: "2026-02-01T10:00:00Z", arrival_date: NIGHT, departure_date: "2026-03-13",
    rooms_count: 1, room_type_id: STD.id, room_revenue: 100, revenue_basis: "net_of_tax", currency: "EUR",
    observed_at: E2, ...over,
  };
}
const derive = (events: ReservationEventRow[], dates = ["2026-03-12", "2026-03-13"]) =>
  deriveReservationSnapshots(events, { asOf: ASOF, referenceSource: "topsys", dates, roomTypeIds: [STD.id], hotelCurrency: "EUR" });
const otb = (out: ReturnType<typeof derive>, date: string, at = E2) =>
  out.rows.find((r) => r.room_type_id === STD.id && r.stay_date === date && Date.parse(r.snapshot_at) === Date.parse(at))?.rooms_otb;

function job(over: Partial<IngestionJobRow>): IngestionJobRow {
  return {
    id: "j", source_system: "topsys", job_type: "api_import:reservations", status: "completed", created_at: "2026-03-10T06:00:00Z",
    finished_at: "2026-03-10T06:00:05Z", records_read: 10, records_written: 10, records_rejected: 0,
    metadata: { dataset: "reservations", observedAt: "2026-03-10T05:00:00Z" }, ...over,
  };
}

test("S11 D-EDGE indisponible : le PMS reste la référence ; D-EDGE seul ne donne jamais une performance globale", () => {
  assert.equal(chooseReferenceSource([res()], ASOF, null).status, "single_pms_source");
  assert.equal(chooseReferenceSource([res({ source_system: "dedge" })], ASOF, null).status, "partial_sources_only");
  const feeds = summarizeFeeds([job({}), job({ id: "d", source_system: "dedge", status: "failed" })], new Date(ASOF));
  assert.deepEqual(feeds.map((f) => f.sourceSystem), ["topsys"], "un flux sans aucun succès n'est pas déclaré connecté");
});

test("S12 Lighthouse indisponible : tarifs concurrents périmés écartés, une saisie manuelle fraîche prend le relais", () => {
  const stale = cell(run({ reservationSnapshots: book(STD, [15, 15, 15, 15]), competitorRates: comps([120, 120, 120], "2026-03-07T05:00:00Z") }));
  assert.equal(stale.signals.compset.value, null);
  assert.equal(stale.signals.compset.missingReason, "no_fresh_competitor_rates");
  const manual = cell(run({ reservationSnapshots: book(STD, [15, 15, 15, 15]), competitorRates: comps([110, 112, 115], "2026-03-10T07:00:00Z", "manual") }));
  assert.equal(manual.compsetMedian, 112);
  assert.deepEqual(manual.signals.compset.detail.ratesBySource, { manual: 3 });
});

test("S13 import manuel de secours : une saisie récente remplace un export PMS périmé, jamais un export PMS frais", () => {
  const out = resolveBySourcePriority([
    { key: "fresh", sourceSystem: "topsys", observedAt: "2026-03-10T05:00:00Z", v: 20 },
    { key: "fresh", sourceSystem: "manual", observedAt: "2026-03-10T07:00:00Z", v: 18 },
    { key: "outage", sourceSystem: "topsys", observedAt: "2026-03-06T05:00:00Z", v: 10 },
    { key: "outage", sourceSystem: "spreadsheet", observedAt: "2026-03-10T07:00:00Z", v: 16 },
  ], 24);
  assert.equal(out.get("fresh")?.sourceSystem, "topsys");
  assert.equal(out.get("outage")?.sourceSystem, "spreadsheet");
});

test("S14 réception répétée d'une même réservation : comptée une seule fois", () => {
  const once = derive([res({ key: "A" })]);
  const thrice = derive([res({ key: "A" }), res({ key: "A" }), res({ key: "A" })]);
  assert.equal(otb(once, NIGHT), 1);
  assert.equal(otb(thrice, NIGHT), 1);
  // Rejeu idempotent d'un lot entier par l'API v1 : src/domain/connectivityApi.contract.test.ts.
});

test("S15 modification d'une réservation : la nuitée quitte l'ancienne date et rejoint la nouvelle", () => {
  const out = derive([
    res({ key: "A", observed_at: E1 }),
    res({ key: "A", arrival_date: "2026-03-13", departure_date: "2026-03-14", observed_at: E2 }),
  ]);
  assert.equal(otb(out, NIGHT, E1), 1);
  assert.equal(otb(out, NIGHT, E2), 0);
  assert.equal(otb(out, "2026-03-13", E2), 1);
});

test("S16 annulation reçue après une modification : la réservation disparaît de toutes les dates", () => {
  const out = derive([
    res({ key: "A", observed_at: E1 }),
    res({ key: "A", arrival_date: "2026-03-13", departure_date: "2026-03-14", observed_at: "2026-03-09T07:00:00Z" }),
    res({ key: "A", arrival_date: "2026-03-13", departure_date: "2026-03-14", status: "cancelled", cancelled_at: "2026-03-09T20:00:00Z", observed_at: E2 }),
  ]);
  // Dernière photo connue de chaque nuitée (celle que lit le moteur) : 0 partout.
  const latest = (date: string) => out.rows.filter((r) => r.room_type_id === STD.id && r.stay_date === date)
    .sort((a, b) => Date.parse(b.snapshot_at) - Date.parse(a.snapshot_at))[0]?.rooms_otb;
  assert.equal(latest(NIGHT), 0);
  assert.equal(latest("2026-03-13"), 0);
});

test("S17 événements reçus dans le désordre : même carnet quel que soit l'ordre d'arrivée", () => {
  const events = [
    res({ key: "A", observed_at: E1 }),
    res({ key: "A", status: "cancelled", cancelled_at: "2026-03-09T00:00:00Z", observed_at: E2 }),
    res({ key: "B", observed_at: E2 }),
    res({ key: "C", observed_at: E1 }),
    res({ key: "C", observed_at: E2 }),
  ];
  const ordered = derive(events);
  const reversed = derive([...events].reverse());
  const shuffled = derive([events[3], events[1], events[4], events[0], events[2]]);
  assert.deepEqual(reversed.rows, ordered.rows);
  assert.deepEqual(shuffled.rows, ordered.rows);
  assert.equal(otb(ordered, NIGHT), 2, "A annulée ; B et C");
});

test("S18 réconciliation après une panne : le PMS revenu reprend la main, les écarts avec la saisie sont signalés, pas écrasés", () => {
  const pmsBack = [{ stay_date: NIGHT, rooms_otb: 24, snapshot_at: "2026-03-10T06:00:00Z", source_system: "topsys" }];
  const manualDuringOutage = [{ stay_date: NIGHT, rooms_otb: 18, snapshot_at: "2026-03-10T04:00:00Z", source_system: "manual" }];
  const gaps = reconcileOnTheBooks(pmsBack, manualDuringOutage, { capacity: 30 });
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].differenceRooms, -6, "saisie 6 chambres sous le PMS");
  const chosen = resolveBySourcePriority([
    { key: NIGHT, sourceSystem: "topsys", observedAt: "2026-03-10T06:00:00Z", v: 24 },
    { key: NIGHT, sourceSystem: "manual", observedAt: "2026-03-10T04:00:00Z", v: 18 },
  ], 24);
  assert.equal(chosen.get(NIGHT)?.sourceSystem, "topsys");
});

test("S19 plusieurs établissements avec des PMS différents : chacun sa source de référence, sans mélange", () => {
  const hotelA = [res({ source_system: "topsys" }), res({ source_system: "dedge" })];
  const hotelB = [res({ source_system: "mews" }), res({ source_system: "siteminder" })];
  assert.deepEqual(chooseReferenceSource(hotelA, ASOF, null), { referenceSource: "topsys", status: "single_pms_source" });
  assert.deepEqual(chooseReferenceSource(hotelB, ASOF, null), { referenceSource: "mews", status: "single_pms_source" });
  // Un même hôtel avec deux PMS exige une configuration explicite, jamais un choix silencieux.
  assert.equal(chooseReferenceSource([...hotelA, res({ source_system: "mews" })], ASOF, null).status, "several_pms_sources_configure_reference");
});

test("S20 données incomplètes ou incohérentes : rejetées avant écriture ; l'inconnu reste inconnu", () => {
  const r = validateCanonicalBatch("reservations", [
    { reservation_key: "ok", external_reservation_id: "ok", status: "confirmed", arrival_date: "2027-01-15", departure_date: "2027-01-17", rooms_count: 1 },
    { reservation_key: "bad", external_reservation_id: "bad", status: "confirmed", arrival_date: "2027-01-17", departure_date: "2027-01-15", rooms_count: 1 },
  ]);
  assert.equal(r.valid.length, 1);
  assert.equal(r.rejectedCount, 1);
  assert.equal((r.valid[0] as Record<string, unknown>).room_revenue ?? null, null, "CA absent : jamais 0");
  // Capacités incohérentes : 30 + 10 ≠ 30 chambres déclarées → maintien.
  const mismatch = run({ roomTypes: [STD, SUP], rateObservations: [rate(STD, 100), rate(SUP, 130)], reservationSnapshots: book(STD, [20, 23, 26, 28]) });
  assert.ok(mismatch.every((c) => c.status === "recommendation" && c.decision.sufficient === false));
  assert.match(cell(mismatch).explanation, /somme des capacités/);
});

test("S21 persistance après déconnexion d'une source : la dernière donnée valide reste utilisée, avec son âge", () => {
  const std = cell(run({
    reservationSnapshots: book(STD, [20, 23, 26, 28]).map((r) => ({ ...r, snapshot_at: r.snapshot_at.replace("2026-03-10T07", "2026-03-09T09") })),
    competitorRates: comps([110, 112, 115], "2026-03-09T06:00:00Z"), // 26 h : périmé à 48 h seulement
  }));
  assert.equal(std.compsetMedian, 112);
  assert.equal(std.evidence.reservationSnapshotAt, "2026-03-09T09:00:00Z");
  assert.equal(std.occupancyPct, 93.33);
  // La persistance en base (lignes conservées, annulation d'import réversible) : supabase/tests/manual_data_ingestion_rls.sql.
});

test("S22 comparaisons J-1, J-3, J-7 : différences de photos horodatées de la même nuitée ; référence trop ancienne = inconnu", () => {
  const std = cell(run({ reservationSnapshots: book(STD, [10, 14, 13, 17]) }));
  assert.deepEqual(std.pickups, { "24h": 4, "3d": 3, "7d": 7 });
  const gap = cell(run({ reservationSnapshots: book(STD, [10, 14, 13, 17]).filter((r) => !r.snapshot_at.startsWith("2026-03-09")) }));
  assert.equal(gap.pickups["24h"], null, "sans photo de la veille, J-1 n'est pas inventé");
});

test("S23 cohérence des tarifs entre catégories : aucune proposition n'inverse la hiérarchie des typologies", () => {
  // Standard presque complète (hausse), Supérieure vide (baisse) : 100 → 115 et 110 → 104,50 inverseraient l'ordre.
  const cells = run({
    hotelRoomCount: 40,
    roomTypes: [STD, SUP],
    rateObservations: [rate(STD, 100), rate(SUP, 110)],
    reservationSnapshots: [...book(STD, [20, 24, 27, 29]), ...book(SUP, [1, 1, 1, 1])],
    eventImpacts: [{ final_rm_score: 95, start_date: NIGHT, end_date: NIGHT }],
  }, { rate_adjustments_pct: { low: -5, normal: 0, high: 10, exceptional: 15 } });
  const std = cell(cells, "STD"), sup = cell(cells, "SUP");
  assert.ok(std.decision.suggestedBar < sup.decision.suggestedBar, "Standard reste sous Supérieure");
  const held = [std, sup].filter((c) => c.decision.strategyCode === "HOLD_ROOM_TYPE_ORDER");
  assert.ok(held.length >= 1);
  for (const h of held) {
    assert.equal(h.decision.suggestedBar, h.currentBar);
    assert.match(h.explanation, /inverserait la hiérarchie/);
    assert.ok((h.evidence.roomTypeOrder as { proposedBeforeGuard: number }).proposedBeforeGuard !== h.currentBar);
  }
  // Sans conflit, les propositions restent indépendantes : Suite très au-dessus n'est pas bloquée.
  const free = run({
    hotelRoomCount: 35, roomTypes: [STD, SUI], rateObservations: [rate(STD, 100), rate(SUI, 300)],
    reservationSnapshots: [...book(STD, [20, 24, 27, 29]), ...book(SUI, [0, 0, 0, 0])],
  });
  assert.ok(free.every((c) => c.status === "recommendation" && c.decision.strategyCode !== "HOLD_ROOM_TYPE_ORDER"));
});

test("S24 réservation reçue à la fois du PMS et de D-EDGE : comptée une fois, rapprochée par la référence canal", () => {
  const events = [
    res({ key: "P1", channel_reference: "OTA-1" }),
    res({ source_system: "dedge", key: "OTA-1", channel_reference: null }),
    res({ source_system: "dedge", key: "OTA-7" }), // connue de D-EDGE seulement
  ];
  assert.equal(otb(derive(events), NIGHT), 1, "D-EDGE n'est jamais additionné au PMS");
  const report = buildReservationSourceReport(events, ASOF, "topsys");
  assert.equal(report.partialMatched, 1);
  const rec = reconcileReservations(events, ASOF, "topsys");
  assert.deepEqual(rec.discrepancies.map((d) => d.kind), ["missing_in_reference"]);
});

test("S25 isolation entre deux hôtels : la preuve SQL existe et est branchée sur la suite locale et la CI", () => {
  // La preuve elle-même (287 contrôles de lecture, écritures croisées, anon refusé) s'exécute
  // sur PostgreSQL avec RLS : supabase/tests/multi_hotel_isolation.sql. Ce test vérifie
  // seulement qu'elle n'a pas été débranchée.
  const sql = readFileSync("supabase/tests/multi_hotel_isolation.sql", "utf8");
  assert.match(sql, /MULTI_HOTEL_ISOLATION_OK/);
  const runner = readFileSync("supabase/tests/local/run_sql_tests.sh", "utf8");
  assert.match(runner, /multi_hotel_isolation\.sql/);
  assert.match(runner, /grep -q "MULTI_HOTEL_ISOLATION_OK"/);
  const ci = readFileSync(".github/workflows/revenue-backend-ci.yml", "utf8");
  assert.match(ci, /run_sql_tests\.sh/);
});

test("S20-bis carnet supérieur à la capacité (export D-EDGE réel, 207 chambres pour 45) : maintien, jamais de baisse", () => {
  // Le carnet baisse (annulations) et la demande est faible : sans garde-fou, le moteur proposait -5 %
  // en ignorant en silence l'occupation impossible.
  const result = run({
    reservationSnapshots: book(STD, [90, 80, 75, 70]),
    competitorRates: comps([80, 80, 80]),
    marketObservations: [{ stay_date: NIGHT, observed_at: "2026-03-10T05:00:00Z", source_status: "imported", demand_index: 10 }],
  }, { weights: { occupancy: 40, pickup: 30, event: 0, compset: 15, market_demand: 15 } });
  const std = cell(result);
  assert.equal(std.decision.sufficient, false);
  assert.equal(std.decision.deltaAmount, 0);
  assert.equal(std.signals.occupancy.missingReason, "otb_exceeds_capacity");
  assert.match(std.explanation, /dépasse la capacité/);
  assert.equal((std.evidence as Record<string, unknown>).otbExceedsCapacity, true);
});
