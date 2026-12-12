import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyBulkChange, applyRounding, buildDependencyTree, computeDerivedRate, detectCycle,
  expandDates, resolveCascade, validateInventoryOverride, validateRules, type RatePlanRule,
} from "./tariffRules";

const rule = (over: Partial<RatePlanRule> & Pick<RatePlanRule, "ratePlanId" | "code">): RatePlanRule => ({
  name: over.code,
  isActive: true,
  planNature: "independent",
  referenceRatePlanId: null,
  calculationMode: null,
  variationValue: null,
  roundingRule: "none",
  floorAmount: null,
  ceilingAmount: null,
  relationActive: true,
  ...over,
});

const BAR = rule({ ratePlanId: "bar", code: "BAR", planNature: "reference" });
const NRF = rule({ ratePlanId: "nrf", code: "NRF", planNature: "derived", referenceRatePlanId: "bar", calculationMode: "percent_minus", variationValue: 10, roundingRule: "nearest_euro" });
const NRF_BB = rule({ ratePlanId: "nrfbb", code: "NRF_BB", planNature: "derived", referenceRatePlanId: "nrf", calculationMode: "fixed_plus", variationValue: 18 });
const GROUP = rule({ ratePlanId: "grp", code: "GROUP", planNature: "independent" });

test("rounding rules: cent, euro, multiple of 5, .99 ending", () => {
  assert.equal(applyRounding(161.555, "none"), 161.56);
  assert.equal(applyRounding(161.5, "nearest_euro"), 162);
  assert.equal(applyRounding(162.4, "nearest_5"), 160);
  assert.equal(applyRounding(162.5, "nearest_5"), 165);
  assert.equal(applyRounding(120, "end_99"), 119.99);
  assert.equal(applyRounding(119.2, "end_99"), 119.99);
  assert.ok(Number.isNaN(applyRounding(Number.NaN, "none")));
});

test("derivation modes compute from the reference rate", () => {
  assert.deepEqual(computeDerivedRate(180, NRF), { ok: true, rate: 162, raw: 162 });
  assert.equal((computeDerivedRate(100, { ...NRF, calculationMode: "percent_plus", variationValue: 15, roundingRule: "none" }) as { rate: number }).rate, 115);
  assert.equal((computeDerivedRate(100, { ...NRF, calculationMode: "fixed_minus", variationValue: 12 }) as { rate: number }).rate, 88);
  assert.equal((computeDerivedRate(100, { ...NRF, calculationMode: "multiplier", variationValue: 1.15, roundingRule: "none" }) as { rate: number }).rate, 115);
});

test("independent, inactive or suspended plans are never recalculated", () => {
  assert.equal(computeDerivedRate(200, GROUP).ok, false);
  assert.equal(computeDerivedRate(200, { ...NRF, relationActive: false }).ok, false);
  assert.equal(computeDerivedRate(200, { ...NRF, isActive: false }).ok, false);
  const steps = resolveCascade("bar", 200, [BAR, NRF, GROUP, { ...NRF_BB, relationActive: false }]);
  assert.deepEqual(steps.map((s) => s.ratePlanId), ["nrf"]);
});

test("bounds are reported, never silently clamped (no hidden 50 EUR floor)", () => {
  const floored = { ...NRF, floorAmount: 150 };
  const r = computeDerivedRate(160, floored);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, "below_floor");
  assert.equal(r.rate, 144);
  const ceiling = computeDerivedRate(500, { ...NRF, ceilingAmount: 300 });
  assert.equal(ceiling.ok === false && ceiling.reason, "above_ceiling");
  // Un tarif bas mais légitime (30 €) reste à 30 €, là où main imposait 50 €.
  assert.equal((computeDerivedRate(40, { ...NRF, calculationMode: "fixed_minus", variationValue: 10, roundingRule: "none" }) as { rate: number }).rate, 30);
  assert.equal(computeDerivedRate(10, { ...NRF, calculationMode: "fixed_minus", variationValue: 10 }).ok, false);
  assert.equal(computeDerivedRate(0, NRF).ok, false);
});

test("cascade propagates through several levels in order", () => {
  const steps = resolveCascade("bar", 180, [BAR, NRF, NRF_BB, GROUP]);
  assert.deepEqual(steps.map((s) => [s.ratePlanId, s.level, s.result.rate]), [["nrf", 1, 162], ["nrfbb", 2, 180]]);
});

test("an out-of-bounds plan stops its own branch only", () => {
  const promo = rule({ ratePlanId: "promo", code: "PROMO", planNature: "derived", referenceRatePlanId: "bar", calculationMode: "percent_minus", variationValue: 20 });
  const steps = resolveCascade("bar", 180, [BAR, { ...NRF, floorAmount: 170 }, NRF_BB, promo]);
  assert.deepEqual(steps.map((s) => [s.ratePlanId, s.result.ok]), [["nrf", false], ["promo", true]]);
});

test("circular dependencies are detected and reported", () => {
  const a = rule({ ratePlanId: "a", code: "A", planNature: "derived", referenceRatePlanId: "b", calculationMode: "percent_minus", variationValue: 5 });
  const b = rule({ ratePlanId: "b", code: "B", planNature: "derived", referenceRatePlanId: "a", calculationMode: "percent_minus", variationValue: 5 });
  assert.deepEqual(detectCycle([a, b]), ["a", "b", "a"]);
  assert.equal(detectCycle([BAR, NRF, NRF_BB]), null);
  const issues = validateRules([a, b]);
  assert.ok(issues.some((i) => i.severity === "error" && i.message.includes("A → B → A")));
  assert.equal(buildDependencyTree([a, b]).length, 2, "les plans en cycle restent visibles");
});

test("rule validation catches incomplete or inconsistent plans", () => {
  const issues = validateRules([
    BAR,
    rule({ ratePlanId: "x", code: "bar", planNature: "independent" }),
    rule({ ratePlanId: "y", code: "Y", planNature: "derived", referenceRatePlanId: null }),
    rule({ ratePlanId: "z", code: "Z", planNature: "derived", referenceRatePlanId: "bar", calculationMode: "percent_minus", variationValue: 120 }),
    rule({ ratePlanId: "w", code: "W", planNature: "derived", referenceRatePlanId: "off", calculationMode: "multiplier", variationValue: 1.1 }),
    rule({ ratePlanId: "off", code: "OFF", isActive: false }),
    rule({ ratePlanId: "f", code: "F", floorAmount: 300, ceilingAmount: 200 }),
  ]);
  const errs = (id: string) => issues.filter((i) => i.ratePlanId === id && i.severity === "error").map((i) => i.message);
  assert.match(errs("x")[0], /doublon/);
  assert.match(errs("y")[0], /référence/);
  assert.match(errs("z")[0], /pourcentage/);
  assert.match(errs("w")[0], /inactif/);
  assert.match(errs("f")[0], /plancher/);
  assert.deepEqual(errs("bar"), []);
});

test("dependency tree puts reference plans first and nests derived plans", () => {
  const tree = buildDependencyTree([GROUP, NRF_BB, NRF, BAR]);
  assert.deepEqual(tree.map((n) => n.rule.code), ["BAR", "GROUP"]);
  assert.equal(tree[0].children[0].rule.code, "NRF");
  assert.equal(tree[0].children[0].children[0].rule.code, "NRF_BB");
});

test("bulk changes keep unknown rates unknown", () => {
  assert.equal(applyBulkChange(200, "delta_pct", 5), 210);
  assert.equal(applyBulkChange(200, "delta_amount", -15), 185);
  assert.equal(applyBulkChange(null, "delta_pct", 5), null);
  assert.equal(applyBulkChange(null, "set", 149), 149);
  assert.equal(applyBulkChange(20, "delta_amount", -30), null);
});

test("inventory overrides cannot exceed the physical room count", () => {
  assert.equal(validateInventoryOverride({ physicalRooms: 10, sellableRooms: 8, outOfOrderRooms: 2 }), null);
  assert.match(validateInventoryOverride({ physicalRooms: 10, sellableRooms: 9, outOfOrderRooms: 2 }) ?? "", /supérieur/);
  assert.match(validateInventoryOverride({ physicalRooms: 10, sellableRooms: null, outOfOrderRooms: 11 }) ?? "", /Hors service/);
  assert.match(validateInventoryOverride({ physicalRooms: null, sellableRooms: -1, outOfOrderRooms: null }) ?? "", /entier/);
  assert.equal(validateInventoryOverride({ physicalRooms: null, sellableRooms: 40, outOfOrderRooms: null }), null);
});

test("date expansion respects bounds and weekdays", () => {
  assert.deepEqual(expandDates("2027-03-01", "2027-03-07", [5, 6]), ["2027-03-05", "2027-03-06"]);
  assert.deepEqual(expandDates("2027-03-07", "2027-03-01"), []);
  assert.equal(expandDates("2027-01-01", "2027-12-31").length, 365);
});

// ------------------------------------------------------------------ propriétés Flex / NRF (v3.5)

test("propriété : un plan dérivé en remise reste strictement moins cher que son plan de référence, ou est refusé", () => {
  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const roundings = ["none", "nearest_euro", "nearest_5", "end_99"] as const;
  let refused = 0;
  for (let i = 0; i < 2000; i++) {
    const reference = Math.round((60 + next() * 340) * 100) / 100;
    const discount = Math.round(next() * 300) / 10; // 0 à 30 %
    const rule = {
      ratePlanId: "nrf", code: "NRF", name: "Non remboursable", isActive: true, planNature: "derived" as const,
      referenceRatePlanId: "bar", calculationMode: "percent_minus" as const, variationValue: discount,
      roundingRule: roundings[i % roundings.length], floorAmount: null, ceilingAmount: null, relationActive: true,
    };
    const result = computeDerivedRate(reference, rule);
    if (discount === 0) continue;
    if (result.ok) assert.ok(result.rate < reference, `${reference} -${discount} % (${rule.roundingRule}) → ${result.rate}`);
    else { assert.equal(result.reason, "rounding_cancels_variation"); refused++; }
  }
  assert.ok(refused > 0, "le cas BAR 100 / NRF -2 % aux 5 € doit être rencontré");
  const r = computeDerivedRate(100, {
    ratePlanId: "nrf", code: "NRF", name: "NRF", isActive: true, planNature: "derived", referenceRatePlanId: "bar",
    calculationMode: "percent_minus", variationValue: 2, roundingRule: "nearest_5", floorAmount: null, ceilingAmount: null, relationActive: true,
  });
  assert.equal(r.ok === false && r.reason, "rounding_cancels_variation");
});

test("propriété : le tarif dérivé est croissant avec le tarif de référence (même règle)", () => {
  for (const roundingRule of ["none", "nearest_euro", "nearest_5", "end_99"] as const) {
    let previous = -Infinity;
    for (let reference = 80; reference <= 300; reference += 0.5) {
      const result = computeDerivedRate(reference, {
        ratePlanId: "nrf", code: "NRF", name: "NRF", isActive: true, planNature: "derived", referenceRatePlanId: "bar",
        calculationMode: "percent_minus", variationValue: 12, roundingRule, floorAmount: null, ceilingAmount: null, relationActive: true,
      });
      if (!result.ok) continue;
      assert.ok(result.rate >= previous, `${roundingRule} : ${reference} → ${result.rate} < ${previous}`);
      previous = result.rate;
    }
  }
});
