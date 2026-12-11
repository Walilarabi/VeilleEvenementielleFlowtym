/**
 * Connectivity Hub : modèle canonique, registre, priorité des sources, état des
 * flux, réconciliation. Données entièrement synthétiques.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CANONICAL_DATASETS, CANONICAL_SCHEMAS, batchFingerprint, findPersonalDataKeys, validateCanonicalBatch,
} from "../../supabase/functions/revenue-api/_shared/connectivity/canonical";
import { CONNECTORS, MATURITY_LEVELS, atLeast } from "../../supabase/functions/revenue-api/_shared/connectivity/registry";
import { resolveBySourcePriority, SOURCE_POLICIES } from "../../supabase/functions/revenue-api/_shared/connectivity/sourcePriority";
import { summarizeFeeds, toSyncRun, type IngestionJobRow } from "../../supabase/functions/revenue-api/_shared/connectivity/syncStatus";
import { reconcileCompetitorRates, reconcileOnTheBooks, reconcileReservations } from "../../supabase/functions/revenue-api/_shared/connectivity/reconciliation";
import { buildReservationSourceReport, type ReservationEventRow } from "../../supabase/functions/revenue-api/_shared/importedData";
import { DATASETS } from "./ingestion/datasets";

// ---------------------------------------------------------------- modèle canonique

test("every canonical dataset matches the file-import datasets (same ids)", () => {
  assert.deepEqual([...CANONICAL_DATASETS].sort(), Object.keys(DATASETS).sort());
  for (const id of CANONICAL_DATASETS) assert.equal(CANONICAL_SCHEMAS[id].id, id);
});

const resa = (over: Record<string, unknown> = {}) => ({
  reservation_key: "SYN-1#1", external_reservation_id: "SYN-1", status: "confirmed",
  arrival_date: "2027-01-15", departure_date: "2027-01-17", rooms_count: 1, room_revenue: 260, revenue_basis: "net_of_tax", currency: "EUR", ...over,
});

test("valid reservations pass unchanged; no implicit conversion of strings to numbers", () => {
  const r = validateCanonicalBatch("reservations", [resa(), resa({ reservation_key: "SYN-2#1", rooms_count: "2" })]);
  assert.equal(r.valid.length, 1);
  assert.equal(r.rejectedCount, 1);
  assert.deepEqual(r.issues.map((i) => [i.index, i.field, i.code]), [[1, "rooms_count", "invalid_value"]]);
});

test("database CHECK rules are enforced before writing", () => {
  const r = validateCanonicalBatch("reservations", [
    resa({ departure_date: "2027-01-15" }),                              // départ = arrivée
    resa({ reservation_key: "k2", status: "confirmed", cancelled_at: "2027-01-01T00:00:00Z" }),
    resa({ reservation_key: "k3", status: "annulée" }),                  // statut non normalisé
    resa({ reservation_key: "k4", arrival_date: "2027-02-30", departure_date: "2027-03-02" }), // date impossible
    resa({ reservation_key: "k5", currency: "eur" }),
    resa({ reservation_key: "k6", unexpected: 1 }),
  ]);
  assert.equal(r.valid.length, 0);
  const codes = r.issues.map((i) => i.code);
  for (const c of ["departure_not_after_arrival", "cancelled_at_without_cancellation", "invalid_value", "unknown_field"]) assert.ok(codes.includes(c), c);
});

test("competitor rate: available needs an amount, sold_out must not carry one", () => {
  const r = validateCanonicalBatch("competitor_rates", [
    { competitor_name: "A", stay_date: "2027-01-15", availability_status: "available" },
    { competitor_name: "B", stay_date: "2027-01-15", availability_status: "sold_out", rate_amount: 120 },
    { competitor_name: "C", stay_date: "2027-01-15", availability_status: "sold_out" },
  ]);
  assert.deepEqual(r.issues.map((i) => i.code), ["available_without_rate", "rate_with_unavailable_status"]);
  assert.equal(r.valid.length, 1);
});

test("requireOneOf, duplicates in batch and monthly budget on day 1", () => {
  const md = validateCanonicalBatch("market_demand", [{ stay_date: "2027-01-15" }, { stay_date: "2027-01-16", demand_index: 50 }, { stay_date: "2027-01-16", demand_index: 51 }]);
  assert.deepEqual(md.issues.map((i) => i.code), ["no_measure", "duplicate_in_batch"]);
  const b = validateCanonicalBatch("budget_targets", [{ granularity: "month", period_start: "2027-01-15", adr_target: 120 }]);
  assert.equal(b.issues[0].code, "month_not_first_day");
});

test("personal data in raw_payload rejects the line (never silently stored)", () => {
  assert.deepEqual(findPersonalDataKeys({ guestName: "x", nested: { email: "x" }, roomCode: "DBL", channel: "OTA" }), ["guestName", "nested.email"]);
  const r = validateCanonicalBatch("reservations", [resa({ raw_payload: { primaryGuest: { lastName: "Synthétique" } } })]);
  assert.equal(r.issues[0].code, "personal_data");
  assert.equal(validateCanonicalBatch("reservations", [resa({ raw_payload: { ratePlanId: "BAR", propertyId: "P1" } })]).valid.length, 1);
});

test("fingerprint ignores record order and key order, changes with content", async () => {
  const a = { stay_date: "2027-01-15", demand_index: 50 }, b = { demand_index: 60, stay_date: "2027-01-16" };
  const f1 = await batchFingerprint("market_demand", "other_rate_shopper", "2026-12-11T06:00:00Z", [a, b]);
  const f2 = await batchFingerprint("market_demand", "other_rate_shopper", "2026-12-11T07:00:00+01:00", [{ demand_index: 60, stay_date: "2027-01-16" }, { demand_index: 50, stay_date: "2027-01-15" }]);
  assert.equal(f1, f2);
  assert.notEqual(f1, await batchFingerprint("market_demand", "other_rate_shopper", "2026-12-11T06:00:00Z", [a, { ...b, demand_index: 61 }]));
});

// ---------------------------------------------------------------- registre

test("registry: no connector writes rates, nothing is claimed beyond simulation, evidence backs every simulated connector", () => {
  const ids = new Set<string>();
  for (const c of CONNECTORS) {
    assert.ok(!ids.has(c.id), `id dupliqué ${c.id}`); ids.add(c.id);
    assert.notEqual(c.rateWrite as string, "enabled");
    assert.ok(MATURITY_LEVELS.includes(c.maturity));
    // Au 11/12/2026, aucune preuve sandbox ou réelle : un niveau supérieur doit apporter sa preuve ici.
    assert.ok(!atLeast(c, "sandbox_tested"), `${c.id} déclaré au-delà de la simulation sans preuve`);
    if (atLeast(c, "simulated")) assert.ok(c.evidence.length > 0, `${c.id} sans preuve`);
    if (c.maturity !== "simulated") assert.ok(c.blockers.length > 0, `${c.id} sans blocage expliqué`);
  }
  assert.equal(CONNECTORS.find((c) => c.id === "dedge_api")?.maturity, "planned");
  assert.equal(CONNECTORS.find((c) => c.id === "lighthouse_api")?.maturity, "planned");
});

test("every dataset has a documented source policy", () => {
  assert.deepEqual(SOURCE_POLICIES.map((p) => p.dataset).sort(), [...CANONICAL_DATASETS].sort());
});

// ---------------------------------------------------------------- priorité des sources

test("source priority: PMS beats manual entry of the same day, but not a fresher manual entry when the PMS export is stale", () => {
  const rows = [
    { key: "2027-01-15", sourceSystem: "topsys", observedAt: "2026-12-11T05:00:00Z", v: 30 },
    { key: "2027-01-15", sourceSystem: "manual", observedAt: "2026-12-11T09:00:00Z", v: 28 },
    { key: "2027-01-16", sourceSystem: "topsys", observedAt: "2026-12-01T05:00:00Z", v: 10 },
    { key: "2027-01-16", sourceSystem: "manual", observedAt: "2026-12-11T09:00:00Z", v: 22 },
    { key: "2027-01-17", sourceSystem: "dedge", observedAt: "2026-12-11T05:00:00Z", v: 5 },
    { key: "2027-01-17", sourceSystem: "spreadsheet", observedAt: "2026-12-11T06:00:00Z", v: 9 },
  ];
  const out = resolveBySourcePriority(rows, 24);
  assert.equal(out.get("2027-01-15")?.sourceSystem, "topsys");
  assert.equal(out.get("2027-01-16")?.sourceSystem, "manual");
  assert.equal(out.get("2027-01-17")?.sourceSystem, "dedge");
});

// ---------------------------------------------------------------- état des flux

const job = (over: Partial<IngestionJobRow>): IngestionJobRow => ({
  id: "j", source_system: "topsys", job_type: "api_import:reservations", status: "completed", created_at: "2026-12-11T06:00:00Z",
  finished_at: "2026-12-11T06:00:05Z", records_read: 10, records_written: 10, records_rejected: 0, metadata: { dataset: "reservations", observedAt: "2026-12-11T05:00:00Z" }, ...over,
});

test("feed status: last success, freshness against SLA, later failure; never 'connected' without success", () => {
  const feeds = summarizeFeeds([
    job({ id: "a" }),
    job({ id: "b", status: "failed", created_at: "2026-12-11T12:00:00Z", error_summary: "WRITE_FAILED" }),
    job({ id: "c", source_system: "lighthouse", job_type: "n8n_import:competitor_rates", created_at: "2026-12-08T06:00:00Z", metadata: { dataset: "competitor_rates", observedAt: "2026-12-08T05:00:00Z" } }),
    job({ id: "d", source_system: "dedge", status: "failed" }),
  ], new Date("2026-12-11T15:00:00Z"));
  assert.equal(feeds.length, 2); // D-EDGE n'a aucun succès : pas de flux déclaré
  const topsys = feeds.find((f) => f.sourceSystem === "topsys")!;
  assert.equal(topsys.freshness, "fresh");
  assert.equal(topsys.ageHours, 10);
  assert.equal(topsys.lastFailure?.jobId, "b");
  const lh = feeds.find((f) => f.sourceSystem === "lighthouse")!;
  assert.equal(lh.freshness, "late");
  assert.equal(lh.lastTransport, "n8n");
  assert.equal(toSyncRun(job({ status: "cancelled", metadata: { revertedAt: "2026-12-11T10:00:00Z" } })).reverted, true);
});

// ---------------------------------------------------------------- réconciliation

const ev = (over: Partial<ReservationEventRow>): ReservationEventRow => ({
  source_system: "topsys", reservation_key: "k", external_reservation_id: "k", channel_reference: null, status: "confirmed",
  booked_at: null, source_updated_at: null, cancelled_at: null, arrival_date: "2027-01-15", departure_date: "2027-01-17",
  rooms_count: 1, room_type_id: null, room_revenue: null, revenue_basis: "unknown", currency: "EUR", channel: null, segment: null,
  observed_at: "2026-12-11T05:00:00Z", created_at: "2026-12-11T05:00:00Z", ...over,
} as ReservationEventRow);

test("reservation reconciliation flags status, dates and missing reservations, consistent with the engine's matching", () => {
  const events = [
    ev({ reservation_key: "P1", external_reservation_id: "P1", channel_reference: "OTA-1" }),
    ev({ reservation_key: "P2", external_reservation_id: "P2", channel_reference: "OTA-2" }),
    ev({ reservation_key: "P3", external_reservation_id: "P3", channel_reference: "OTA-3", arrival_date: "2027-01-20", departure_date: "2027-01-22" }),
    ev({ source_system: "dedge", reservation_key: "OTA-1", external_reservation_id: "OTA-1", status: "confirmed" }),            // ok
    ev({ source_system: "dedge", reservation_key: "OTA-2", external_reservation_id: "OTA-2", status: "cancelled" }),            // annulée côté CM seulement
    ev({ source_system: "dedge", reservation_key: "OTA-3", external_reservation_id: "OTA-3" }),                                // dates différentes
    ev({ source_system: "dedge", reservation_key: "OTA-9", external_reservation_id: "OTA-9" }),                                // absente du PMS
    ev({ source_system: "dedge", reservation_key: "OTA-8", external_reservation_id: "OTA-8", status: "cancelled" }),            // annulée et absente : pas d'alerte
  ];
  const asOf = "2026-12-11T10:00:00Z";
  const rec = reconcileReservations(events, asOf, "topsys");
  assert.equal(rec.matched, buildReservationSourceReport(events, asOf, "topsys").partialMatched);
  assert.deepEqual(rec.discrepancies.map((d) => [d.kind, d.partialReservation]).sort(), [
    ["dates_conflict", "OTA-3"], ["missing_in_reference", "OTA-9"], ["status_conflict", "OTA-2"],
  ]);
  assert.equal(reconcileReservations(events, asOf, null).discrepancies.length, 0);
});

test("on-the-books reconciliation ignores small gaps and snapshots too far apart in time", () => {
  const ref = [
    { stay_date: "2027-01-15", rooms_otb: 30, snapshot_at: "2026-12-11T05:00:00Z", source_system: "topsys" },
    { stay_date: "2027-01-16", rooms_otb: 30, snapshot_at: "2026-12-11T05:00:00Z", source_system: "topsys" },
    { stay_date: "2027-01-17", rooms_otb: 30, snapshot_at: "2026-12-11T05:00:00Z", source_system: "topsys" },
  ];
  const others = [
    { stay_date: "2027-01-15", rooms_otb: 31, snapshot_at: "2026-12-11T08:00:00Z", source_system: "manual" },   // dans la tolérance
    { stay_date: "2027-01-16", rooms_otb: 38, snapshot_at: "2026-12-11T08:00:00Z", source_system: "manual" },   // écart réel
    { stay_date: "2027-01-17", rooms_otb: 40, snapshot_at: "2026-12-08T08:00:00Z", source_system: "manual" },   // trop ancien : du pickup possible
  ];
  const d = reconcileOnTheBooks(ref, others, { capacity: 45 });
  assert.equal(d.length, 1);
  assert.equal(d[0].stayDate, "2027-01-16");
  assert.equal(d[0].differenceRooms, 8);
});

test("competitor rate reconciliation compares two sources for the same competitor and night", () => {
  const d = reconcileCompetitorRates([
    { competitor_id: "c1", stay_date: "2027-01-15", rate_amount: 150, observed_at: "2026-12-11T05:00:00Z", source_system: "lighthouse" },
    { competitor_id: "c1", stay_date: "2027-01-15", rate_amount: 199, observed_at: "2026-12-11T07:00:00Z", source_system: "manual" },
    { competitor_id: "c2", stay_date: "2027-01-15", rate_amount: 150, observed_at: "2026-12-11T05:00:00Z", source_system: "lighthouse" },
    { competitor_id: "c2", stay_date: "2027-01-15", rate_amount: 155, observed_at: "2026-12-11T07:00:00Z", source_system: "manual" },
  ]);
  assert.equal(d.length, 1);
  assert.equal(d[0].competitorId, "c1");
  assert.equal(d[0].differencePct, 32.7);
});
