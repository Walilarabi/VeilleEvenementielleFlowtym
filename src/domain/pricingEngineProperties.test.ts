/**
 * Tests par propriétés du moteur tarifaire (pricing_v3_5_room_type).
 *
 * Jeu entièrement synthétique, généré par un pseudo-aléatoire à graine fixe (reproductible) :
 * aucune donnée hôtelière réelle. Ces tests vérifient des invariants de conception (monotonie,
 * garde-fous, hiérarchie, prudence face aux données douteuses), pas la justesse des tarifs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  configWarnings, generateRoomTypeRecommendations, leadDaysIn, parsePricingConfig,
  type CellRecommendation, type EngineInput, type ExpectedOtbInput, type PricingConfig,
} from "../../supabase/functions/revenue-api/_shared/pricingEngine";

// ------------------------------------------------------------------ générateur à graine fixe

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T>(r: () => number, list: T[]): T => list[Math.floor(r() * list.length)];
const between = (r: () => number, lo: number, hi: number) => lo + (hi - lo) * r();
const int = (r: () => number, lo: number, hi: number) => Math.floor(between(r, lo, hi + 1));

// ------------------------------------------------------------------ fabrique d'entrées

const ASOF = "2026-03-10T08:00:00Z";
const NIGHT = "2026-03-12"; // J-2
const STD = { id: "rt-std", code: "STD", name: "Standard", rooms_count: 30 };
const SUP = { id: "rt-sup", code: "SUP", name: "Supérieure", rooms_count: 10 };
const SUI = { id: "rt-sui", code: "SUI", name: "Suite", rooms_count: 5 };

interface Ctx {
  weights: Record<string, number>;
  adjustments: { low: number; normal: number; high: number; exceptional: number };
  maxChangePct: number;
  minimumSources: number;
  paceCurve: boolean;
  compsetMedian: number | null;
  marketIndex: number | null;
  eventScore: number | null;
  pickupRooms: number;
  current: number;
}

function randomCtx(r: () => number): Ctx {
  const low = -int(r, 2, 10), high = int(r, 2, 10);
  return {
    weights: {
      occupancy: pick(r, [20, 30, 40, 50]), pickup: pick(r, [0, 10, 20, 30]), event: pick(r, [0, 10]),
      compset: pick(r, [0, 10, 20, 30]), market_demand: pick(r, [0, 10, 20]),
    },
    adjustments: { low, normal: 0, high, exceptional: high + int(r, 0, 10) },
    maxChangePct: pick(r, [5, 10, 15, 20]),
    minimumSources: pick(r, [1, 2]),
    paceCurve: r() < 0.5,
    compsetMedian: r() < 0.8 ? Math.round(between(r, 70, 160)) : null,
    marketIndex: r() < 0.6 ? Math.round(between(r, 0, 100)) : null,
    eventScore: r() < 0.3 ? int(r, 20, 100) : null,
    pickupRooms: int(r, 0, 6),
    current: Math.round(between(r, 80, 200)),
  };
}

function config(ctx: Ctx, extra: Record<string, unknown> = {}): PricingConfig {
  const parsed = parsePricingConfig({
    base_rate_plan_code: "BAR",
    weights: ctx.weights,
    thresholds: { normal: 40, high: 65, exceptional: 85 },
    rate_adjustments_pct: ctx.adjustments,
    max_observation_age_hours: 48, max_inventory_age_hours: 48, max_pickup_snapshot_age_hours: 36,
    pickup_window_weights: { "24h": 1, "3d": 1, "7d": 1 },
    pickup_scale_pct_of_capacity: { "24h": 10, "3d": 20, "7d": 30 },
    minimum_sources: ctx.minimumSources, minimum_weight_coverage_pct: 30,
    compset_los: 1, compset_pos: 1, minimum_compset_hotels: 3, compset_gap_scale_pct: 20,
    compset_room_type: "standard", compset_rate_plan: "bar", compset_channel: "brand",
    market_demand_source_channel: "brand", market_demand_los: 1, market_demand_guests: 2,
    ...(ctx.paceCurve ? { occupancy_pace_curve: [{ lead_days: 0, expected_occupancy_pct: 85 }, { lead_days: 14, expected_occupancy_pct: 40 }, { lead_days: 60, expected_occupancy_pct: 10 }] } : {}),
    ...extra,
  }, { floor: 60, ceiling: 600, maxChangePct: ctx.maxChangePct });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.config;
}

const rate = (rt: { id: string }, amount: number, at = "2026-03-10T06:00:00Z", stay = NIGHT) =>
  ({ room_type_id: rt.id, stay_date: stay, snapshot_at: at, rate_amount: amount, availability_status: "available", source_status: "imported" });
const otb = (rt: { id: string }, rooms: number, at: string, stay = NIGHT, source_system: string | null = null) =>
  ({ room_type_id: rt.id, stay_date: stay, snapshot_at: at, source_status: "imported", rooms_otb: rooms, source_system });

function input(ctx: Ctx, occRooms: number, over: Partial<EngineInput> = {}): EngineInput {
  const pickup = Math.min(ctx.pickupRooms, occRooms);
  return {
    asOf: ASOF,
    dates: [NIGHT],
    currency: "EUR",
    hotelRoomCount: 30,
    roomTypes: [STD],
    ratePlan: { id: "rp-bar", code: "BAR", name: "BAR" },
    rateObservations: [rate(STD, ctx.current)],
    inventorySnapshots: [],
    reservationSnapshots: [otb(STD, occRooms - pickup, "2026-03-09T06:00:00Z", NIGHT, "topsys"), otb(STD, occRooms, "2026-03-10T06:00:00Z", NIGHT, "topsys")],
    competitorRates: ctx.compsetMedian === null ? [] : [-8, 0, 8].map((d, i) => ({
      stay_date: NIGHT, competitor_id: `c${i}`, rate_amount: ctx.compsetMedian! + d, observed_at: "2026-03-10T05:00:00Z", source_status: "imported",
    })),
    marketObservations: ctx.marketIndex === null ? [] : [{ stay_date: NIGHT, observed_at: "2026-03-10T05:00:00Z", source_status: "imported", demand_index: ctx.marketIndex }],
    eventImpacts: ctx.eventScore === null ? [] : [{ final_rm_score: ctx.eventScore, start_date: NIGHT, end_date: NIGHT }],
    allowedSourceStatuses: ["live", "imported"],
    ...over,
  };
}

const only = (cells: ReturnType<typeof generateRoomTypeRecommendations>, code = "STD") =>
  cells.find((c) => c.roomType.code === code && c.status === "recommendation") as CellRecommendation;
const run = (ctx: Ctx, occRooms: number, over: Partial<EngineInput> = {}, extra: Record<string, unknown> = {}) =>
  only(generateRoomTypeRecommendations(input(ctx, occRooms, over), config(ctx, extra)));

const CASES = 250;

// ------------------------------------------------------------------ monotonie

test("P1 monotonie : plus de chambres réservées (le reste égal) ne fait jamais baisser le tarif proposé", () => {
  const r = rng(101);
  for (let i = 0; i < CASES; i++) {
    const ctx = randomCtx(r);
    let previous = -Infinity;
    for (let rooms = ctx.pickupRooms; rooms <= 30; rooms++) {
      const cell = run(ctx, rooms);
      assert.ok(cell.decision.suggestedBar >= previous - 1e-9,
        `cas ${i} : ${rooms} chambres → ${cell.decision.suggestedBar} < ${previous} (${JSON.stringify(ctx)})`);
      previous = cell.decision.suggestedBar;
    }
  }
});

test("P2 monotonie : des concurrents plus chers ne font jamais baisser notre proposition", () => {
  const r = rng(202);
  for (let i = 0; i < CASES; i++) {
    const ctx = randomCtx(r);
    if (!ctx.weights.compset) ctx.weights.compset = 20;
    const rooms = int(r, ctx.pickupRooms, 30);
    let previous = -Infinity;
    for (let median = 60; median <= 220; median += 10) {
      const cell = run({ ...ctx, compsetMedian: median }, rooms);
      assert.ok(cell.decision.suggestedBar >= previous - 1e-9, `cas ${i} : médiane ${median} → ${cell.decision.suggestedBar} < ${previous}`);
      previous = cell.decision.suggestedBar;
    }
  }
});

test("P3 monotonie : une demande marché plus forte ne fait jamais baisser la proposition", () => {
  const r = rng(303);
  for (let i = 0; i < CASES; i++) {
    const ctx = randomCtx(r);
    if (!ctx.weights.market_demand) ctx.weights.market_demand = 20;
    const rooms = int(r, ctx.pickupRooms, 30);
    let previous = -Infinity;
    for (let index = 0; index <= 100; index += 5) {
      const cell = run({ ...ctx, marketIndex: index }, rooms);
      assert.ok(cell.decision.suggestedBar >= previous - 1e-9, `cas ${i} : indice ${index} → ${cell.decision.suggestedBar} < ${previous}`);
      previous = cell.decision.suggestedBar;
    }
  }
});

// ------------------------------------------------------------------ garde-fous

test("P4 garde-fous : plancher, plafond et variation maximale toujours respectés", () => {
  const r = rng(404);
  for (let i = 0; i < CASES * 2; i++) {
    const ctx = randomCtx(r);
    const cell = run(ctx, int(r, ctx.pickupRooms, 30));
    const { suggestedBar } = cell.decision;
    assert.ok(suggestedBar >= 60 && suggestedBar <= 600);
    assert.ok(Math.abs(suggestedBar - ctx.current) <= ctx.current * ctx.maxChangePct / 100 + 0.01,
      `cas ${i} : ${ctx.current} → ${suggestedBar} dépasse ${ctx.maxChangePct} %`);
    if (!cell.decision.sufficient) assert.equal(suggestedBar, ctx.current, "maintien = tarif inchangé");
  }
});

test("P5 variation journalière : deux calculs dans la même journée ne cumulent pas deux variations maximales", () => {
  const r = rng(505);
  let exercised = 0;
  for (let i = 0; i < CASES; i++) {
    const ctx = randomCtx(r);
    // Il y a 24 h le tarif valait `ctx.current` ; un premier calcul a déjà été appliqué ce matin.
    const morning = run(ctx, int(r, ctx.pickupRooms, 30), { rateObservations: [rate(STD, ctx.current, "2026-03-09T07:00:00Z")] });
    const applied = morning.decision.suggestedBar;
    const evening = run({ ...ctx, current: applied }, 30, {
      rateObservations: [rate(STD, ctx.current, "2026-03-09T07:00:00Z"), rate(STD, applied, "2026-03-10T07:30:00Z")],
    });
    const bound = ctx.current * ctx.maxChangePct / 100 + 0.02;
    assert.ok(Math.abs(evening.decision.suggestedBar - ctx.current) <= bound,
      `cas ${i} : ${ctx.current} → ${applied} → ${evening.decision.suggestedBar} en moins de 24 h`);
    if (evening.decision.dailyCapApplied) exercised++;
  }
  assert.ok(exercised > 10, "la borne journalière doit être réellement sollicitée par le jeu de test");
});

test("P6 une source absente pèse exactement comme une source neutre (50) dans le score effectif, mais compte comme absente dans la couverture", () => {
  const r = rng(606);
  for (let i = 0; i < CASES; i++) {
    const ctx = randomCtx(r);
    ctx.weights.market_demand = 20;
    const rooms = int(r, ctx.pickupRooms, 30);
    const missing = run({ ...ctx, marketIndex: null }, rooms);
    const neutral = run({ ...ctx, marketIndex: 50 }, rooms);
    assert.ok(Math.abs((missing.decision.score ?? 50) - (neutral.decision.score ?? 50)) < 0.02, `cas ${i}`);
    assert.ok(missing.decision.confidenceScore < neutral.decision.confidenceScore);
  }
});

test("P7 une source périmée est traitée comme absente (même décision)", () => {
  const r = rng(707);
  for (let i = 0; i < 100; i++) {
    const ctx = randomCtx(r);
    if (ctx.compsetMedian === null) continue;
    const rooms = int(r, ctx.pickupRooms, 30);
    const stale = input(ctx, rooms);
    stale.competitorRates = stale.competitorRates.map((c) => ({ ...c, observed_at: "2026-03-08T07:00:00Z" })); // 49 h
    const a = only(generateRoomTypeRecommendations(stale, config(ctx)));
    const b = run({ ...ctx, compsetMedian: null }, rooms);
    assert.equal(a.signals.compset.value, null);
    assert.equal(a.decision.suggestedBar, b.decision.suggestedBar);
  }
});

test("P8 l'ordre des lignes lues ne change jamais le résultat, même avec des horodatages égaux", () => {
  const r = rng(808);
  for (let i = 0; i < 100; i++) {
    const ctx = randomCtx(r);
    const base = input(ctx, int(r, ctx.pickupRooms, 30));
    // Deux observations de tarif au même instant, montants différents : donnée contradictoire.
    base.rateObservations = [rate(STD, ctx.current), { ...rate(STD, ctx.current + 7), snapshot_at: "2026-03-10T06:00:00Z" }];
    const shuffled: EngineInput = {
      ...base,
      rateObservations: [...base.rateObservations].reverse(),
      reservationSnapshots: [...base.reservationSnapshots].reverse(),
      competitorRates: [...base.competitorRates].reverse(),
    };
    const a = generateRoomTypeRecommendations(base, config(ctx));
    const b = generateRoomTypeRecommendations(shuffled, config(ctx));
    assert.deepEqual(a.map((c) => c.status === "recommendation" ? [c.currentBar, c.decision.suggestedBar] : c.reason),
      b.map((c) => c.status === "recommendation" ? [c.currentBar, c.decision.suggestedBar] : c.reason), `cas ${i}`);
  }
});

// ------------------------------------------------------------------ hiérarchie des typologies

test("P9 hiérarchie : pour une même nuit, l'ordre des tarifs entre typologies n'est jamais inversé", () => {
  const r = rng(909);
  for (let i = 0; i < CASES; i++) {
    const ctx = randomCtx(r);
    const rates = [Math.round(between(r, 80, 150)), Math.round(between(r, 80, 220)), Math.round(between(r, 120, 400))];
    const types = [STD, SUP, SUI];
    const cells = generateRoomTypeRecommendations({
      ...input(ctx, 0),
      hotelRoomCount: 45,
      roomTypes: types,
      rateObservations: types.map((t, k) => rate(t, rates[k])),
      reservationSnapshots: types.flatMap((t) => {
        const rooms = int(r, 0, t.rooms_count);
        return [otb(t, Math.max(0, rooms - 2), "2026-03-09T06:00:00Z"), otb(t, rooms, "2026-03-10T06:00:00Z")];
      }),
    }, config({ ...ctx, minimumSources: 1 })).filter((c): c is CellRecommendation => c.status === "recommendation");
    for (const a of cells) for (const b of cells) {
      if (a.currentBar < b.currentBar) {
        assert.ok(a.decision.suggestedBar < b.decision.suggestedBar,
          `cas ${i} : ${a.roomType.code} ${a.currentBar}→${a.decision.suggestedBar} vs ${b.roomType.code} ${b.currentBar}→${b.decision.suggestedBar}`);
      }
    }
  }
});

// ------------------------------------------------------------------ oscillation

test("P10 pas d'oscillation : en appliquant chaque jour la proposition, le sens ne s'inverse pas quand le paramétrage n'est pas signalé à risque", () => {
  const r = rng(1010);
  let checked = 0;
  for (let i = 0; i < 150; i++) {
    const ctx = randomCtx(r);
    ctx.weights.compset = pick(r, [10, 20, 30]);
    if (ctx.compsetMedian === null) ctx.compsetMedian = 120;
    const cfg = config({ ...ctx, minimumSources: 1 });
    if (cfg.configWarnings.some((w) => w.startsWith("Risque d'oscillation"))) continue;
    checked++;
    const rooms = int(r, ctx.pickupRooms, 30);
    let current = ctx.current;
    let previous = ctx.current;
    let lastDirection = 0;
    for (let day = 0; day < 20; day++) {
      const cell = only(generateRoomTypeRecommendations(input({ ...ctx, current }, rooms, {
        rateObservations: [rate(STD, previous, "2026-03-09T06:00:00Z"), rate(STD, current)],
      }), cfg));
      const direction = Math.sign(cell.decision.deltaAmount);
      if (direction !== 0 && lastDirection !== 0) assert.equal(direction, lastDirection, `cas ${i}, jour ${day} : inversion de sens`);
      if (direction !== 0) lastDirection = direction;
      previous = current;
      current = cell.decision.suggestedBar;
    }
  }
  assert.ok(checked > 50);
});

test("P11 le paramétrage à risque d'oscillation ou non monotone est signalé", () => {
  const base = randomCtx(rng(1111));
  const risky = config({ ...base, weights: { occupancy: 10, pickup: 0, event: 0, compset: 90, market_demand: 0 }, maxChangePct: 20 });
  assert.ok(risky.configWarnings.some((w) => w.startsWith("Risque d'oscillation")));
  const drifting = config({ ...base, adjustments: { low: -5, normal: 2, high: 5, exceptional: 10 } });
  assert.ok(drifting.configWarnings.some((w) => w.includes("pas de zone neutre")));
  const inverted = config({ ...base, adjustments: { low: -5, normal: 0, high: 12, exceptional: 8 } });
  assert.ok(inverted.configWarnings.some((w) => w.includes("non croissant")));
  assert.deepEqual(configWarnings(inverted), inverted.configWarnings);
});

// ------------------------------------------------------------------ carnet attendu (réservations fantômes)

const expected = (raw: number, exp: number, source = "topsys", perimeter: ExpectedOtbInput["perimeter"] = "reference"): ExpectedOtbInput => ({
  sourceSystem: source, perimeter, method: "test",
  nights: [{ stayDate: NIGHT, rawRoomsOtb: raw, expectedRoomsOtb: exp, standardDeviationRooms: 1, roomsWithUnestimatedSlices: 0 }],
});

test("P12 carnet attendu : il ne rend jamais une proposition plus agressive (même sens ou maintien, amplitude ≤, couverture ≤)", () => {
  const r = rng(1212);
  let softened = 0;
  for (let i = 0; i < CASES * 2; i++) {
    const ctx = randomCtx(r);
    const rooms = int(r, Math.max(1, ctx.pickupRooms), 30);
    const exp = Math.round(rooms * r() * 10) / 10;
    const without = run(ctx, rooms);
    const withGuard = run(ctx, rooms, { expectedOtb: expected(rooms, exp) });
    const d0 = without.decision.deltaAmount, d1 = withGuard.decision.deltaAmount;
    assert.ok(d1 === 0 || Math.sign(d1) === Math.sign(d0), `cas ${i} : sens ${d0} → ${d1}`);
    assert.ok(Math.abs(d1) <= Math.abs(d0) + 1e-9, `cas ${i} : amplitude ${d0} → ${d1}`);
    assert.ok(withGuard.decision.confidenceScore <= without.decision.confidenceScore);
    if (Math.abs(d1) < Math.abs(d0)) softened++;
  }
  assert.ok(softened > 20, "le garde-fou doit réellement modérer une partie des cas");
});

test("P13 carnet attendu : 28 chambres réservées dont 6 attendues ne déclenchent pas de hausse ; la couverture affichée baisse", () => {
  const ctx: Ctx = { ...randomCtx(rng(1313)), weights: { occupancy: 40, pickup: 30, event: 0, compset: 20, market_demand: 10 },
    adjustments: { low: -5, normal: 0, high: 5, exceptional: 10 }, paceCurve: false, compsetMedian: 110, marketIndex: 55,
    eventScore: null, pickupRooms: 6, current: 110, minimumSources: 2, maxChangePct: 15 };
  const raw = run(ctx, 28);
  assert.ok(raw.decision.deltaAmount > 0, "sans garde-fou, le carnet brut pousse à la hausse");
  const guarded = run(ctx, 28, { expectedOtb: expected(28, 6) });
  assert.equal(guarded.decision.deltaAmount, 0);
  assert.equal(guarded.signals.occupancy.value, 50, "lecture brute haussière, lecture attendue baissière : neutralité retenue");
  assert.ok(guarded.decision.confidenceScore < raw.decision.confidenceScore - 30);
  assert.match(guarded.reasons.join(" "), /Carnet attendu 6 chambre\(s\) pour 28 réservée\(s\)/);
  assert.equal((guarded.evidence.phantomGuard as { applied: boolean }).applied, true);
});

test("P14 carnet attendu calculé sur une autre source que le carnet lu : non appliqué, et dit", () => {
  const ctx = randomCtx(rng(1414));
  const cell = run(ctx, 25, { expectedOtb: expected(80, 12, "dedge", "partial_source") });
  const guard = cell.evidence.phantomGuard as { applied: boolean; reason: string };
  assert.equal(guard.applied, false);
  assert.equal(guard.reason, "expected_otb_other_source");
  assert.ok((cell.evidence.knowledge as { unknowns: string[] }).unknowns.some((u) => u.includes("autre source")));
  const off = run(ctx, 25, { expectedOtb: expected(25, 5) }, { expected_otb_guard: false });
  assert.equal(off.evidence.phantomGuard, null, "désactivable explicitement");
});

// ------------------------------------------------------------------ baisse « par réflexe »

test("P15 occupation faible mais tarif déjà sous le marché : pas de baisse sans marché faible", () => {
  const ctx: Ctx = { ...randomCtx(rng(1515)), weights: { occupancy: 50, pickup: 20, event: 0, compset: 20, market_demand: 10 },
    adjustments: { low: -8, normal: 0, high: 5, exceptional: 10 }, paceCurve: true, compsetMedian: 128, marketIndex: null,
    eventScore: null, pickupRooms: 0, current: 100, minimumSources: 2, maxChangePct: 15 };
  // 3 chambres sur 30 à J-2 pour 80 % attendus : signaux internes très bas ; concurrents 28 % plus chers.
  const held = run(ctx, 3);
  assert.equal(held.decision.deltaAmount, 0);
  assert.equal(held.decision.strategyCode, "HOLD_CUT_ALREADY_BELOW_MARKET");
  assert.match(held.explanation, /Rien ne prouve qu'une baisse remplirait l'hôtel/);
  const weakMarket = run({ ...ctx, marketIndex: 10 }, 3);
  assert.ok(weakMarket.decision.deltaAmount < 0, "marché faible attesté : la baisse reste possible");
  const aboveMarket = run({ ...ctx, compsetMedian: 90 }, 3);
  assert.ok(aboveMarket.decision.deltaAmount < 0, "au-dessus du marché : la baisse reste possible");
  const allowed = run(ctx, 3, {}, { allow_cut_below_compset_median: true });
  assert.ok(allowed.decision.deltaAmount < 0, "l'hôtel peut lever la règle explicitement");
});

// ------------------------------------------------------------------ sources indépendantes, délai, connaissance

test("P16 occupation + pickup = un seul carnet : ils ne suffisent pas à faire deux sources", () => {
  const ctx: Ctx = { ...randomCtx(rng(1616)), weights: { occupancy: 50, pickup: 50, event: 0, compset: 0, market_demand: 0 },
    adjustments: { low: -5, normal: 0, high: 5, exceptional: 10 }, minimumSources: 2, compsetMedian: null, marketIndex: null, eventScore: null, pickupRooms: 5 };
  const held = run(ctx, 29);
  assert.equal(held.decision.sufficient, false);
  assert.deepEqual(held.decision.independentFamilies, ["carnet"]);
  const legacy = run(ctx, 29, {}, { independent_sources_rule: "signals" });
  assert.equal(legacy.decision.sufficient, true, "ancienne règle disponible explicitement");
});

test("P17 délai compté en jour local de l'hôtel (Paris), pas en jour UTC", () => {
  // 23:30 UTC le 10/03 = 00:30 le 11/03 à Paris : la nuit du 12 est à J-1, pas J-2.
  assert.equal(leadDaysIn("2026-03-10T23:30:00Z", "2026-03-12", "Europe/Paris"), 1);
  assert.equal(leadDaysIn("2026-03-10T23:30:00Z", "2026-03-12", null), 2);
  assert.equal(leadDaysIn("2026-07-10T22:30:00Z", "2026-07-12", "Europe/Paris"), 1, "heure d'été");
  assert.equal(leadDaysIn("2026-03-10T23:30:00Z", "2026-03-12", "Pas/UnFuseau"), 2, "fuseau inconnu : repli UTC");
});

test("P18 le moteur déclare ce qu'il ne sait pas (démarrage sans historique)", () => {
  const ctx = randomCtx(rng(1818));
  const cold = run(ctx, 15);
  const knowledge = cold.evidence.knowledge as { maturity: string; unknowns: string[] };
  assert.equal(knowledge.maturity, "cold_start");
  assert.ok(knowledge.unknowns.some((u) => u.includes("Élasticité prix inconnue")));
  assert.ok(knowledge.unknowns.some((u) => u.includes("non calibrés")));
  assert.ok(knowledge.unknowns.some((u) => u.includes("Annulations futures non estimées")));
  const calibrated = run(ctx, 15, {}, { calibration: { calibrated_at: "2027-01-15", protocol_version: "calibration_v1", dataset_label: "export test" }, occupancy_pace_curve_source: "calibrated_on_history" });
  assert.equal((calibrated.evidence.knowledge as { maturity: string }).maturity, "calibrated");
  assert.throws(() => config(ctx, { calibration: { calibrated_at: "pas une date", protocol_version: "v1", dataset_label: "x" } }), /calibration/);
});
