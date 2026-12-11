import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInventoryCells, buildRateCells, inventoryCellKey, rateCellKey, summarizeCoverage, type CalendarEntry, type RatePlanRow, type RoomTypeRow } from "./ratePlanningGrid";

const rooms: RoomTypeRow[] = [{ id: "dbl", code: "DBL", name: "Double", roomsCount: 10, isActive: true }, { id: "ste", code: "STE", name: "Suite", roomsCount: null, isActive: true }];
const plans: RatePlanRow[] = [
  { id: "bar", code: "BAR", name: "BAR", roomTypeId: null, isActive: true, refundable: true, mealPlan: null },
  { id: "ste-only", code: "STEPKG", name: "Package suite", roomTypeId: "ste", isActive: true, refundable: true, mealPlan: null },
];
const entry = (over: Partial<CalendarEntry>): CalendarEntry => ({
  id: "e", roomTypeId: "dbl", ratePlanId: "bar", stayDate: "2027-03-01", rateAmount: 180, minStay: null, maxStay: null,
  closedToArrival: false, closedToDeparture: false, stopSell: false, origin: "manual", version: 1, updatedAt: "2026-12-11T10:00:00Z", ...over,
});

test("Flowtym planning wins over PMS observation, and the gap is exposed", () => {
  const cells = buildRateCells({
    roomTypes: rooms, ratePlans: plans, dates: ["2027-03-01", "2027-03-02"],
    entries: [entry({})],
    observations: [
      { roomTypeId: "dbl", ratePlanId: "bar", stayDate: "2027-03-01", rateAmount: 170, availabilityStatus: "available", snapshotAt: "2026-12-01T00:00:00Z", sourceSystem: "topsys" },
      { roomTypeId: "dbl", ratePlanId: "bar", stayDate: "2027-03-01", rateAmount: 175, availabilityStatus: "available", snapshotAt: "2026-12-05T00:00:00Z", sourceSystem: "topsys" },
      { roomTypeId: "dbl", ratePlanId: "bar", stayDate: "2027-03-02", rateAmount: 165, availabilityStatus: "available", snapshotAt: "2026-12-05T00:00:00Z", sourceSystem: "topsys" },
    ],
    recommendations: [],
  });
  const c1 = cells.get(rateCellKey("dbl", "bar", "2027-03-01"))!;
  assert.equal(c1.displayedRate, 180);
  assert.equal(c1.displayedSource, "flowtym");
  assert.equal(c1.observation?.rateAmount, 175, "dernier snapshot retenu");
  assert.equal(c1.deltaVsPms, 5);
  const c2 = cells.get(rateCellKey("dbl", "bar", "2027-03-02"))!;
  assert.equal(c2.displayedSource, "pms");
  assert.equal(c2.deltaVsPms, null);
});

test("sold-out or closed PMS markers are not shown as prices, missing data stays empty", () => {
  const cells = buildRateCells({
    roomTypes: rooms, ratePlans: plans, dates: ["2027-03-01"], entries: [],
    observations: [{ roomTypeId: "dbl", ratePlanId: "bar", stayDate: "2027-03-01", rateAmount: 0, availabilityStatus: "sold_out", snapshotAt: "2026-12-05T00:00:00Z", sourceSystem: "topsys" }],
    recommendations: [],
  });
  const c = cells.get(rateCellKey("dbl", "bar", "2027-03-01"))!;
  assert.equal(c.displayedRate, null);
  assert.equal(c.displayedSource, null);
  assert.equal(c.observation?.availabilityStatus, "sold_out");
});

test("room-type specific plans only appear on their room type; only pending recommendations attach", () => {
  const cells = buildRateCells({
    roomTypes: rooms, ratePlans: plans, dates: ["2027-03-01"], entries: [], observations: [],
    recommendations: [
      { id: "r1", roomTypeId: "dbl", ratePlanId: "bar", stayDate: "2027-03-01", suggestedRate: 199, currentRate: 180, confidenceScore: 60, dataQualityStatus: "degraded", explanation: null, status: "pending" },
      { id: "r2", roomTypeId: "ste", ratePlanId: "bar", stayDate: "2027-03-01", suggestedRate: 300, currentRate: 280, confidenceScore: 60, dataQualityStatus: "valid", explanation: null, status: "rejected" },
    ],
  });
  assert.equal(cells.has(rateCellKey("dbl", "ste-only", "2027-03-01")), false);
  assert.equal(cells.has(rateCellKey("ste", "ste-only", "2027-03-01")), true);
  assert.equal(cells.get(rateCellKey("dbl", "bar", "2027-03-01"))!.recommendation?.id, "r1");
  assert.equal(cells.get(rateCellKey("ste", "bar", "2027-03-01"))!.recommendation, null);
  const cov = summarizeCoverage(cells.values());
  assert.deepEqual(cov, { total: 3, flowtym: 0, pms: 0, empty: 3, pendingRecos: 1, divergent: 0 });
});

test("inventory: manual override wins, stop sell means zero capacity, overbooking is not clamped", () => {
  const cells = buildInventoryCells({
    roomTypes: rooms, dates: ["2027-03-01", "2027-03-02", "2027-03-03"],
    snapshots: [
      { roomTypeId: "dbl", stayDate: "2027-03-01", snapshotAt: "2026-12-05T00:00:00Z", sourceSystem: "pms", totalRooms: 10, sellableRooms: 10, roomsSold: 9, roomsAvailable: 1, outOfOrderRooms: 0 },
      { roomTypeId: "dbl", stayDate: "2027-03-02", snapshotAt: "2026-12-05T00:00:00Z", sourceSystem: "topsys", totalRooms: null, sellableRooms: null, roomsSold: null, roomsAvailable: 4, outOfOrderRooms: null },
    ],
    overrides: [
      { id: "o1", roomTypeId: "dbl", stayDate: "2027-03-01", sellableRooms: 8, outOfOrderRooms: 2, stopSell: false, note: null, version: 1, updatedAt: "x" },
      { id: "o2", roomTypeId: "ste", stayDate: "2027-03-03", sellableRooms: 3, outOfOrderRooms: null, stopSell: true, note: null, version: 1, updatedAt: "x" },
    ],
  });
  const a = cells.get(inventoryCellKey("dbl", "2027-03-01"))!;
  assert.deepEqual([a.capacity, a.capacitySource, a.roomsSold, a.remaining], [8, "manual", 9, -1]);
  const b = cells.get(inventoryCellKey("dbl", "2027-03-02"))!;
  assert.deepEqual([b.capacity, b.remaining, b.capacitySource], [null, 4, null]);
  const c = cells.get(inventoryCellKey("ste", "2027-03-03"))!;
  assert.deepEqual([c.capacity, c.capacitySource, c.physicalRooms], [0, "manual", null]);
  assert.equal(cells.get(inventoryCellKey("ste", "2027-03-01"))!.remaining, null);
});
