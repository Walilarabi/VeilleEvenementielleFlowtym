/**
 * Banc de rendu du planning tarifaire, données SYNTHÉTIQUES générées ici.
 * Monte le vrai composant RatePlanningGrid (sans base : le client Supabase factice n'est
 * jamais appelé tant qu'on n'enregistre pas) et publie ses mesures dans window.__bench.
 * Lancé par scripts/perf/planningGridBench.mjs (Vite + Playwright).
 */
import React, { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/index.css';
import { RatePlanningGrid } from '../../src/components/planning/RatePlanningGrid';
import { buildRateCells } from '../../src/domain/ratePlanningGrid';
import type { PlanningData } from '../../src/services/ratePlanningRepository';

const params = new URLSearchParams(location.search);
const nights = Number(params.get('nights') ?? 60);
const roomCount = Number(params.get('rooms') ?? 5);
const iso = (days: number) => new Date(Date.parse('2027-01-02T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
const dates = Array.from({ length: nights }, (_, i) => iso(i));
const roomTypes = Array.from({ length: roomCount }, (_, i) => ({ id: `rt${i}`, code: `RT${i}`, name: `Typologie ${i}`, roomsCount: 10, isActive: true }));
const ratePlans = ['BAR', 'NRF', 'BB', 'FLEX'].map((c) => ({ id: c, code: c, name: c, roomTypeId: null, isActive: true, refundable: c !== 'NRF', mealPlan: c === 'BB' ? 'BB' : null }));
const observations = roomTypes.flatMap((rt, r) => ratePlans.flatMap((p, k) => dates.map((d, j) => ({
  roomTypeId: rt.id, ratePlanId: p.id, stayDate: d, rateAmount: 100 + r * 20 + k * 5 + (j % 7) * 3,
  availabilityStatus: 'available', snapshotAt: '2027-01-01T06:00:00Z', sourceSystem: 'synthetique',
}))));
const data: PlanningData = {
  roomTypes, ratePlans, rules: new Map(), entries: [], observations, recommendations: [],
  snapshots: roomTypes.flatMap((rt) => dates.map((d) => ({ roomTypeId: rt.id, stayDate: d, snapshotAt: '2027-01-01T06:00:00Z', sourceSystem: 'synthetique', totalRooms: 10, sellableRooms: 10, roomsSold: 5 } as never))),
  overrides: [],
};
const fakeSupabase = new Proxy({}, { get() { throw new Error('banc : aucun appel réseau attendu'); } }) as never;

const t0 = performance.now();
const rateCells = buildRateCells({ roomTypes, ratePlans, dates, entries: [], observations, recommendations: [] });
const tCells = performance.now();

function Probe() {
  useLayoutEffect(() => {
    const tCommit = performance.now();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      (window as unknown as { __bench: unknown }).__bench = {
        nights, roomTypes: roomCount, cells: rateCells.size,
        buildCellsMs: +(tCells - t0).toFixed(1),
        renderCommitMs: +(tCommit - tCells).toFixed(1),
        firstPaintMs: +(performance.now() - tCells).toFixed(1),
        domNodes: document.getElementsByTagName('*').length,
      };
    }));
  }, []);
  return null;
}

createRoot(document.getElementById('root')!).render(
  <>
    <RatePlanningGrid supabase={fakeSupabase} hotelId="synthetique" currency="EUR" data={data} rateCells={rateCells}
      dates={dates} canEdit onSaved={() => {}} onShowToast={() => {}} />
    <Probe />
  </>,
);
