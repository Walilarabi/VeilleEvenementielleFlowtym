import { test } from "node:test";
import assert from "node:assert/strict";
import { planBulkEdit, planCellEdit } from "./planningEdits";
import { buildRateCells, rateCellKey, type CalendarEntry, type RatePlanRow, type RoomTypeRow } from "./ratePlanningGrid";
import type { RatePlanRule } from "./tariffRules";

const rooms: RoomTypeRow[] = [{ id: "dbl", code: "DBL", name: "Double", roomsCount: 10, isActive: true }];
const plans: RatePlanRow[] = ["bar", "nrf", "nrfbb", "grp"].map((id) => ({ id, code: id.toUpperCase(), name: id, roomTypeId: null, isActive: true, refundable: null, mealPlan: null }));
const base = { name: "", isActive: true, roundingRule: "none" as const, floorAmount: null, ceilingAmount: null, relationActive: true };
const rules: RatePlanRule[] = [
  { ...base, ratePlanId: "bar", code: "BAR", planNature: "reference", referenceRatePlanId: null, calculationMode: null, variationValue: null },
  { ...base, ratePlanId: "nrf", code: "NRF", planNature: "derived", referenceRatePlanId: "bar", calculationMode: "percent_minus", variationValue: 10, roundingRule: "nearest_euro" },
  { ...base, ratePlanId: "nrfbb", code: "NRFBB", planNature: "derived", referenceRatePlanId: "nrf", calculationMode: "fixed_plus", variationValue: 18 },
  { ...base, ratePlanId: "grp", code: "GRP", planNature: "independent", referenceRatePlanId: null, calculationMode: null, variationValue: null },
];
const entry = (over: Partial<CalendarEntry>): CalendarEntry => ({
  id: "e", roomTypeId: "dbl", ratePlanId: "bar", stayDate: "2027-03-01", rateAmount: 180, minStay: 2, maxStay: null,
  closedToArrival: false, closedToDeparture: false, stopSell: false, origin: "manual", version: 3, updatedAt: "x", ...over,
});
const cellsWith = (entries: CalendarEntry[], obs: { plan: string; date: string; rate: number }[] = []) => buildRateCells({
  roomTypes: rooms, ratePlans: plans, dates: ["2027-03-01", "2027-03-02"], entries, recommendations: [],
  observations: obs.map((o) => ({ roomTypeId: "dbl", ratePlanId: o.plan, stayDate: o.date, rateAmount: o.rate, availabilityStatus: "available", snapshotAt: "2026-12-01T00:00:00Z", sourceSystem: "topsys" })),
});

test("single edit keeps restrictions and version, and cascades to derived plans only", () => {
  const cells = cellsWith([entry({}), entry({ id: "n", ratePlanId: "nrf", rateAmount: 162, version: 7, minStay: 3 })]);
  const { entries, failures } = planCellEdit({ cell: cells.get(rateCellKey("dbl", "bar", "2027-03-01"))!, rateAmount: 200, cascade: true, rules, cells });
  assert.deepEqual(failures, []);
  assert.deepEqual(entries.map((e) => [e.ratePlanId, e.rateAmount, e.origin, e.expectedVersion, e.minStay]), [
    ["bar", 200, "manual", 3, 2], ["nrf", 180, "derived", 7, 3], ["nrfbb", 198, "derived", null, null],
  ]);
  const noCascade = planCellEdit({ cell: cells.get(rateCellKey("dbl", "bar", "2027-03-01"))!, rateAmount: 200, cascade: false, rules, cells });
  assert.equal(noCascade.entries.length, 1);
});

test("out-of-bounds derived plans are reported, not clamped", () => {
  const cells = cellsWith([]);
  const floored = rules.map((r) => (r.ratePlanId === "nrf" ? { ...r, floorAmount: 150 } : r));
  const { entries, failures } = planCellEdit({ cell: cells.get(rateCellKey("dbl", "bar", "2027-03-01"))!, rateAmount: 160, cascade: true, rules: floored, cells });
  assert.deepEqual(entries.map((e) => e.ratePlanId), ["bar"]);
  assert.deepEqual(failures.map((f) => [f.ratePlanId, f.reason, f.rate]), [["nrf", "below_floor", 144]]);
});

test("bulk delta uses the displayed base, skips unknown bases, and explicit selections beat cascade", () => {
  const cells = cellsWith([entry({})], [{ plan: "bar", date: "2027-03-02", rate: 150 }, { plan: "nrf", date: "2027-03-02", rate: 100 }]);
  const res = planBulkEdit({
    dates: ["2027-03-01", "2027-03-02"], roomTypeIds: ["dbl"], ratePlanIds: ["bar", "nrf"], mode: "delta_pct", value: 10,
    minStay: "unchanged", stopSell: "unchanged", cascade: true, rules, cells,
  });
  const byKey = new Map(res.entries.map((e) => [`${e.ratePlanId}:${e.stayDate}`, e]));
  assert.equal(byKey.get("bar:2027-03-01")?.rateAmount, 198);
  assert.equal(byKey.get("bar:2027-03-02")?.rateAmount, 165, "base = observation PMS");
  assert.equal(byKey.get("nrf:2027-03-02")?.rateAmount, 110, "plan choisi explicitement : delta appliqué, pas la cascade");
  assert.equal(byKey.get("nrf:2027-03-01"), undefined, "NRF du 1er : aucune base connue");
  assert.equal(res.skippedNoBase, 1);
  assert.equal(byKey.get("nrfbb:2027-03-02")?.rateAmount, 128, "NRFBB suit la valeur explicite de NRF (110 + 18)");
  assert.equal(byKey.get("nrfbb:2027-03-01"), undefined, "NRF du 1er inchangé : son dérivé ne bouge pas");
  assert.equal(new Set(res.entries.map((e) => `${e.ratePlanId}:${e.stayDate}`)).size, res.entries.length, "aucun doublon");
});

test("restrictions-only bulk never changes rates", () => {
  const cells = cellsWith([entry({})]);
  const res = planBulkEdit({
    dates: ["2027-03-01"], roomTypeIds: ["dbl"], ratePlanIds: ["bar", "grp"], mode: "restrictions_only", value: 0,
    minStay: 3, stopSell: "closed", cascade: true, rules, cells,
  });
  assert.deepEqual(res.entries.map((e) => [e.ratePlanId, e.rateAmount, e.minStay, e.stopSell]), [["bar", 180, 3, true], ["grp", null, 3, true]]);
});
