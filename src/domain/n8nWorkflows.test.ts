/**
 * Workflows n8n livrés (n8n/workflows/*.json) : structure, absence de secret,
 * cohérence avec la spécification OpenAPI, et exécution du code de leurs nœuds
 * Code sur des données synthétiques, hors n8n (contexte $input / $() simulé).
 * Ce test ne remplace pas un import dans une vraie instance n8n.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { buildOpenApiSpec } from "../../supabase/functions/revenue-api/_shared/connectivity/openapi";
import { validateCanonicalBatch, type CanonicalDataset } from "../../supabase/functions/revenue-api/_shared/connectivity/canonical";

const DIR = new URL("../../n8n/workflows/", import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith(".json")).sort();
const load = (f: string) => JSON.parse(readFileSync(new URL(f, DIR), "utf8"));
const ALLOWED_TYPES = new Set([
  "n8n-nodes-base.webhook", "n8n-nodes-base.set", "n8n-nodes-base.httpRequest", "n8n-nodes-base.code", "n8n-nodes-base.respondToWebhook",
  "n8n-nodes-base.emailReadImap", "n8n-nodes-base.extractFromFile", "n8n-nodes-base.scheduleTrigger", "n8n-nodes-base.emailSend",
]);

test("three importable workflows are delivered", () => {
  assert.deepEqual(files, ["flowtym-01-depot-webhook.json", "flowtym-02-tarifs-concurrents-courriel-csv.json", "flowtym-03-surveillance-fraicheur.json"]);
});

for (const f of files) {
  test(`${f}: graph is consistent, no secret, only documented FLOWTYM routes`, () => {
    const wf = load(f);
    const names = wf.nodes.map((n: any) => n.name);
    assert.equal(new Set(names).size, names.length, "noms de nœuds uniques");
    assert.equal(new Set(wf.nodes.map((n: any) => n.id)).size, names.length, "ids uniques");
    for (const n of wf.nodes) assert.ok(ALLOWED_TYPES.has(n.type), `type ${n.type}`);
    for (const [from, out] of Object.entries<any>(wf.connections)) {
      assert.ok(names.includes(from), from);
      for (const branch of out.main) for (const c of branch) assert.ok(names.includes(c.node), c.node);
    }
    const targets = new Set(Object.values<any>(wf.connections).flatMap((o) => o.main.flat().map((c: any) => c.node)));
    const roots = names.filter((n: string) => !targets.has(n));
    assert.equal(roots.length, 1, `un seul déclencheur : ${roots}`);
    const text = JSON.stringify(wf);
    assert.ok(!/"credentials"\s*:/.test(text), "aucun identifiant embarqué");
    assert.ok(!/eyJ[A-Za-z0-9_-]{10,}\.|sb_secret_|service_role|sk_live_/.test(text), "aucun jeton ni clé secrète");
    assert.ok(!/"password"\s*:\s*"[^"]/.test(text), "aucun mot de passe");
    const paths = Object.keys((buildOpenApiSpec() as any).paths);
    for (const n of wf.nodes.filter((x: any) => x.type === "n8n-nodes-base.httpRequest")) {
      const url: string = n.parameters.url;
      if (url.includes("/auth/v1/token")) { assert.equal(n.parameters.method, "POST"); continue; }
      const route = url.split("/functions/v1/revenue-api")[1]?.replace(/\{\{[^}]*hotelId[^}]*\}\}/, "{hotelId}");
      assert.ok(route, url);
      const templ = route.replace(/\{\{[^}]*\}\}$/, "");
      assert.ok(paths.some((p) => p === route || p.startsWith(templ)), `route non documentée : ${route}`);
      const headers = n.parameters.headerParameters.parameters.map((h: any) => h.name);
      assert.ok(headers.includes("X-Flowtym-Client") && headers.includes("Authorization") && headers.includes("apikey"));
      assert.ok(["GET", "POST"].includes(n.parameters.method));
    }
  });
}

/** Exécute le code d'un nœud Code avec un contexte n8n simulé. */
function runCode(wf: any, nodeName: string, input: any[], others: Record<string, any[]> = {}) {
  const node = wf.nodes.find((n: any) => n.name === nodeName);
  assert.ok(node, nodeName);
  const $input = { all: () => input, first: () => input[0] };
  const $ = (name: string) => ({ all: () => others[name], first: () => others[name][0] });
  return new Function("$input", "$", node.parameters.jsCode)($input, $) as any[];
}

test("workflow 01: the split node produces valid canonical batches of 1000 with deterministic keys", () => {
  const wf = load("flowtym-01-depot-webhook.json");
  const records = Array.from({ length: 2500 }, (_, i) => ({ stay_date: `2027-0${1 + Math.floor(i / 1000)}-${String(1 + (i % 28)).padStart(2, "0")}`, demand_index: i % 100 }));
  // Clés naturelles uniques par lot : une seule mesure par date dans chaque lot synthétique.
  const unique = records.filter((r, i, a) => a.findIndex((x) => x.stay_date === r.stay_date) === i);
  const body = { dataset: "market_demand", sourceSystem: "other_rate_shopper", observedAt: "2026-12-11T06:00:00Z", records: unique, runKey: "export-2026-12-11" };
  const out = runCode(wf, "Découpage en lots", [], { "Webhook dépôt": [{ json: { body } }] });
  assert.equal(out.length, 1);
  assert.equal(out[0].json.idempotencyKey, "export-2026-12-11-market_demand-0");
  assert.equal(validateCanonicalBatch("market_demand", out[0].json.payload.records).rejectedCount, 0);
  const big = runCode(wf, "Découpage en lots", [], { "Webhook dépôt": [{ json: { body: { ...body, records, runKey: undefined } } }] });
  assert.deepEqual(big.map((i) => i.json.payload.records.length), [1000, 1000, 500]);
  assert.ok(big.every((i) => i.json.idempotencyKey === ""));
  assert.throws(() => runCode(wf, "Découpage en lots", [], { "Webhook dépôt": [{ json: { body: { ...body, dataset: "rates" } } }] }), /dataset inconnu/);
  // Seules onInvalid et dryRun sont relayées à l'API ; toute autre option est ignorée.
  const withOptions = runCode(wf, "Découpage en lots", [], { "Webhook dépôt": [{ json: { body: { ...body, options: { dryRun: true, onInvalid: "skip_invalid", connectorId: "x" } } } }] });
  assert.deepEqual(withOptions[0].json.payload.options, { onInvalid: "skip_invalid", dryRun: true });
  assert.deepEqual(out[0].json.payload.options, {});
});

test("workflow 02: CSV rows are mapped to valid competitor rates; sold out carries no amount; bad values are left for the API to reject", () => {
  const wf = load("flowtym-02-tarifs-concurrents-courriel-csv.json");
  const rows = [
    { Date: "15/01/2027", Hotel: "Concurrent Synthétique A", Rate: "159,00 €" },
    { Date: "2027-01-15", Hotel: "Concurrent Synthétique B", Rate: "complet" },
    { Date: "2027-01-16", Hotel: "Concurrent Synthétique A", Rate: "abc" },
  ];
  const out = runCode(wf, "Mapping vers le modèle canonique", rows.map((json) => ({ json })), { "Courriel reçu": [{ json: { date: "2026-12-11T05:30:00Z" } }] });
  const { payload } = out[0].json;
  assert.equal(payload.observedAt, "2026-12-11T05:30:00.000Z");
  assert.equal(payload.options.onInvalid, "skip_invalid");
  assert.deepEqual(payload.records[0], { competitor_name: "Concurrent Synthétique A", stay_date: "2027-01-15", availability_status: "available", rate_amount: 159 });
  assert.deepEqual(payload.records[1], { competitor_name: "Concurrent Synthétique B", stay_date: "2027-01-15", availability_status: "sold_out" });
  const v = validateCanonicalBatch(out[0].json.dataset as CanonicalDataset, payload.records);
  assert.equal(v.valid.length, 2);
  assert.deepEqual(v.issues.map((i) => i.field), ["rate_amount"]);
});

test("workflow 03: alerts only on late or failed feeds", () => {
  const wf = load("flowtym-03-surveillance-fraicheur.json");
  const ok = runCode(wf, "Flux en retard ou en échec", [{ json: { statusCode: 200, body: { feeds: [{ dataset: "reservations", sourceSystem: "topsys", freshness: "fresh", lastFailure: null }] } } }]);
  assert.deepEqual(ok, []);
  const late = runCode(wf, "Flux en retard ou en échec", [{ json: { statusCode: 200, body: { feeds: [
    { dataset: "competitor_rates", sourceSystem: "lighthouse", freshness: "late", ageHours: 74, lastFailure: null },
    { dataset: "reservations", sourceSystem: "topsys", freshness: "fresh", lastFailure: { error: "WRITE_FAILED" } },
  ] } } }]);
  assert.equal(late[0].json.subject, "FLOWTYM : 2 flux de données à vérifier");
  assert.match(late[0].json.text, /il y a 74 h/);
  assert.throws(() => runCode(wf, "Flux en retard ou en échec", [{ json: { statusCode: 401, body: { message: "jeton expiré" } } }]), /401/);
});

test("response check stops the execution on any refusal and passes replays", () => {
  const wf = load("flowtym-01-depot-webhook.json");
  const pass = runCode(wf, "Contrôle de la réponse", [{ json: { statusCode: 200, body: { jobId: "j", replayed: true, dataset: "market_demand" } } }]);
  assert.equal(pass[0].json.replayed, true);
  assert.throws(() => runCode(wf, "Contrôle de la réponse", [{ json: { statusCode: 422, body: { error: "VALIDATION_FAILED", message: "Lot refusé", issues: [{ index: 3, field: "demand_index", message: "trop grand" }] } } }]), /422 VALIDATION_FAILED.*ligne 3/);
});
