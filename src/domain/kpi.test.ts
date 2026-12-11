import { test } from "node:test";
import assert from "node:assert/strict";
import {
  calculateAlos, calculateAvailableRoomNights, calculateCancellationRatePct, calculateGrossPickup,
  calculateLeadDays, calculateNetPickupFromMovements, calculatePace, calculatePickupWindow,
  calculatePublishedRateIndex, calculateStandardPickups, calculateVariationPct, calculateVariationPoints,
  calculateWeightedLeadTimeDays, isRevparConsistent, otbAsOf, summarizePerformance, type OtbSnapshot,
} from "./revenueMetrics";

test("available room nights remove out-of-order rooms and reject impossible values", () => {
  assert.equal(calculateAvailableRoomNights(45, 2), 43);
  assert.equal(calculateAvailableRoomNights(45, 46), null);
  assert.equal(calculateAvailableRoomNights(-1), null);
});

test("multi-day ADR is total revenue over total room nights, never an average of daily ADRs", () => {
  const summary = summarizePerformance([
    { stayDate: "2026-03-01", roomNightsSold: 40, availableRoomNights: 45, roomRevenueNet: 8000 }, // ADR 200
    { stayDate: "2026-03-02", roomNightsSold: 5, availableRoomNights: 45, roomRevenueNet: 500 },   // ADR 100
  ])!;
  assert.equal(summary.adr, 8500 / 45);          // 188.89, not (200+100)/2 = 150
  assert.equal(summary.occupancyPct, 45 / 90 * 100);
  assert.equal(summary.revpar, 8500 / 90);
  assert.equal(summary.trevpar, null, "TRevPAR unknown when total revenue is missing");
  assert.ok(isRevparConsistent(summary.revpar!, summary.occupancyPct!, summary.adr!));
});

test("an invalid line invalidates the aggregate instead of being silently dropped", () => {
  assert.equal(summarizePerformance([
    { stayDate: "2026-03-01", roomNightsSold: 46, availableRoomNights: 45, roomRevenueNet: 1 },
  ]), null);
});

test("occupancy change is expressed in points, rate change in percent", () => {
  assert.equal(calculateVariationPoints(70, 65), 5);
  assert.equal(calculateVariationPct(110, 100), 10);
  assert.equal(calculateVariationPct(10, 0), null);
  assert.equal(calculateVariationPct(null, 100), null);
});

test("cancellation rate, ALOS and weighted lead time", () => {
  assert.equal(calculateCancellationRatePct(10, 50), 20);
  assert.equal(calculateCancellationRatePct(60, 50), null);
  assert.equal(calculateAlos(30, 12), 2.5);
  assert.equal(calculateAlos(30, 0), null);
  assert.equal(calculateWeightedLeadTimeDays([{ leadTimeDays: 10, roomNights: 3 }, { leadTimeDays: 40, roomNights: 1 }]), 17.5);
});

test("gross and net pickup from movements", () => {
  assert.equal(calculateGrossPickup(8), 8);
  assert.equal(calculateNetPickupFromMovements(8, 3, 1, 0), 6);
  assert.equal(calculateNetPickupFromMovements(8, -1), null);
});

const snaps: OtbSnapshot[] = [
  { snapshotAt: "2026-03-01T06:00:00Z", roomsOtb: 10, revenueOtb: 1500 },
  { snapshotAt: "2026-03-05T06:00:00Z", roomsOtb: 14, revenueOtb: 2200 },
  { snapshotAt: "2026-03-07T06:00:00Z", roomsOtb: 13, revenueOtb: 2050 },
  { snapshotAt: "2026-03-08T06:00:00Z", roomsOtb: 18, revenueOtb: 2900 },
  { snapshotAt: "2026-03-09T06:00:00Z", roomsOtb: 99, revenueOtb: 9999 }, // future relative to asOf
];

test("OTB as of an instant never reads a later snapshot", () => {
  assert.equal(otbAsOf(snaps, "2026-03-08T12:00:00Z", 48)!.roomsOtb, 18);
  assert.equal(otbAsOf(snaps, "2026-03-08T12:00:00Z", 1), null, "too old");
});

test("J-1, J-3, J-7 net pickup come from timestamped snapshot differences", () => {
  const p = calculateStandardPickups(snaps, "2026-03-08T12:00:00Z", 30);
  assert.equal(p.d1.netPickupRooms, 18 - 13);
  assert.equal(p.d1.revenuePickup, 2900 - 2050);
  assert.equal(p.d3.netPickupRooms, 18 - 14);
  assert.equal(p.d7.netPickupRooms, 18 - 10);
  assert.equal(p.d7.referenceSnapshotAt, "2026-03-01T06:00:00Z");
});

test("a reference snapshot older than the tolerance makes the window unknown", () => {
  const r = calculatePickupWindow(snaps, "2026-03-08T12:00:00Z", 2, 12);
  // Reference instant 2026-03-06T12:00Z; last snapshot before it is 03-05 06:00 (30 h earlier) > 12 h.
  assert.equal(r.netPickupRooms, null);
  assert.equal(r.missingReason, "no_reference_snapshot");
});

test("lead days, pace and published rate index", () => {
  assert.equal(calculateLeadDays("2026-03-08T23:30:00Z", "2026-03-10"), 2);
  assert.equal(calculateLeadDays("2026-03-08T00:00:00Z", "2026-03-07"), -1);
  assert.deepEqual(calculatePace(18, 15), { roomsDelta: 3, pct: 20 });
  assert.ok(Math.abs(calculatePublishedRateIndex(110, 100)! - 110) < 1e-9);
  assert.equal(calculatePublishedRateIndex(110, null), null);
});
