// Tests sur DONNÉES SYNTHÉTIQUES : faux client qui reproduit le plafond « Max rows » de Supabase.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readAllPages } from "../../supabase/functions/revenue-api/_shared/pagedRead.ts";

/** Requête factice : `.limit()` et `.range()` comme PostgREST, réponse plafonnée à `serverCap` lignes. */
function fakeQuery(source: () => any[], serverCap: number, onPage?: (n: number) => void) {
  let from = 0, to = Infinity, page = 0;
  const q: any = {
    limit: (n: number) => { to = n - 1; return q; },
    range: (a: number, b: number) => { from = a; to = b; return q; },
    then: (resolve: any) => {
      onPage?.(page++);
      const rows = source();
      resolve({ data: rows.slice(from, Math.min(to + 1, from + serverCap)), error: null });
    },
  };
  return q;
}

const rows = Array.from({ length: 25_000 }, (_, i) => ({ id: `SYNTH-${i}`, v: i }));

test("constat : .limit(10000) ne renvoie que 1 000 lignes sous le plafond Supabase, sans erreur", async () => {
  const { data, error } = await fakeQuery(() => rows, 1000).limit(10000);
  assert.equal(error, null);
  assert.equal(data.length, 1000);
  // L'ancien contrôle « data.length >= 10000 » ne se déclenchait donc jamais.
  assert.equal(data.length >= 10000, false);
});

test("readAllPages lit tout malgré le plafond serveur, même plus bas que la page demandée", async () => {
  for (const cap of [1000, 500, 137]) {
    const r = await readAllPages(() => fakeQuery(() => rows, cap), { maxRows: 100_000 });
    assert.equal(r.status, "ok");
    assert.equal(r.rows.length, rows.length, `plafond ${cap}`);
    assert.deepEqual(new Set(r.rows.map((x: any) => x.id)).size, rows.length);
  }
});

test("insertion concurrente entre deux pages : aucune ligne perdue ni comptée deux fois", async () => {
  const live = [...rows];
  let inserted = 0;
  const r = await readAllPages(() => fakeQuery(() => live, 1000, (p) => {
    // tri décroissant : les nouvelles lignes arrivent en tête et décalent les pages suivantes
    if (p === 0 && inserted++ < 3) live.unshift({ id: `SYNTH-NEW-${inserted}`, v: -inserted });
  }), { maxRows: 100_000 });
  assert.equal(r.status, "ok");
  const ids = new Set(r.rows.map((x: any) => x.id));
  assert.equal(ids.size, r.rows.length, "pas de doublon");
  for (const row of rows) assert.ok(ids.has(row.id), `ligne ${row.id} perdue`);
});

test("au-delà du plafond explicite : statut truncated et aucune ligne rendue (calcul refusé)", async () => {
  const r = await readAllPages(() => fakeQuery(() => rows, 1000), { maxRows: 20_000 });
  assert.equal(r.status, "truncated");
  assert.equal(r.rows.length, 0);
  assert.equal(r.maxRows, 20_000);
});

test("erreur de lecture : remontée telle quelle", async () => {
  const q: any = { range: () => q, then: (res: any) => res({ data: null, error: { message: "boom" } }) };
  const r = await readAllPages(() => q, { maxRows: 10 });
  assert.equal(r.status, "error");
  assert.equal(r.error?.message, "boom");
});
