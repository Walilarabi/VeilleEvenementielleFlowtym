/**
 * Tests de contrat de l'API d'intégration v1.
 * 1. La spécification commitée est exactement celle générée depuis le modèle canonique (pas de dérive).
 * 2. Les exemples de la spécification passent la validation ; les règles annoncées sont tenues.
 * 3. Le comportement HTTP (codes, idempotence, rejeu, conflit, dry-run, droits) est vérifié
 *    sur un stockage EN MÉMOIRE : ce n'est pas un test contre PostgREST ni contre la base.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildOpenApiSpec, OPENAPI_EXAMPLES } from "../../supabase/functions/revenue-api/_shared/connectivity/openapi";
import { CANONICAL_DATASETS, CANONICAL_SCHEMAS, validateCanonicalBatch, type CanonicalDataset } from "../../supabase/functions/revenue-api/_shared/connectivity/canonical";
import {
  handleIntegrationApi, type ApiContext, type ApiRequest, type IntegrationStore, type NewJob,
} from "../../supabase/functions/revenue-api/_shared/connectivity/integrationApi";
import type { IngestionJobRow } from "../../supabase/functions/revenue-api/_shared/connectivity/syncStatus";

const SPEC_PATH = new URL("../../docs/api/flowtym-integration-v1.openapi.json", import.meta.url);

test("committed OpenAPI spec equals the generated one (run: npx tsx scripts/generate-openapi.ts)", () => {
  assert.deepEqual(JSON.parse(readFileSync(SPEC_PATH, "utf8")), JSON.parse(JSON.stringify(buildOpenApiSpec())));
});

test("spec record schemas list exactly the canonical fields, required fields and enums", () => {
  const spec = buildOpenApiSpec() as any;
  for (const id of CANONICAL_DATASETS) {
    const s = spec.components.schemas[`${id}_record`];
    assert.deepEqual(Object.keys(s.properties).sort(), CANONICAL_SCHEMAS[id].fields.map((f) => f.key).sort(), id);
    assert.deepEqual([...s.required].sort(), CANONICAL_SCHEMAS[id].fields.filter((f) => f.required).map((f) => f.key).sort(), id);
    for (const f of CANONICAL_SCHEMAS[id].fields.filter((x) => x.enumValues)) {
      assert.deepEqual(s.properties[f.key].enum.filter((v: unknown) => v !== null), [...f.enumValues!], `${id}.${f.key}`);
    }
    assert.ok(spec.paths[`/v1/hotels/{hotelId}/ingest/${id}`].post, id);
  }
});

test("every example of the spec is a valid canonical batch", () => {
  for (const id of CANONICAL_DATASETS) {
    const r = validateCanonicalBatch(id, OPENAPI_EXAMPLES[id]);
    assert.equal(r.rejectedCount, 0, `${id} : ${JSON.stringify(r.issues)}`);
  }
});

// ---------------------------------------------------------------- comportement HTTP

const HOTEL = { id: "11111111-1111-4111-8111-111111111111", organization_id: "org-1", timezone: "Europe/Paris", currency: "EUR", room_count: 45 };

class MemoryStore implements IntegrationStore {
  jobs: (IngestionJobRow & { organization_id: string; hotel_id: string })[] = [];
  written: { jobId: string; dataset: CanonicalDataset; count: number }[] = [];
  failWrite = false;
  private keys = new Set<string>();
  private seq = 0;
  async findJobByIdempotencyKey(org: string, key: string) {
    return this.jobs.find((j) => j.organization_id === org && j.idempotency_key === key) ?? null;
  }
  async createJob(job: NewJob) {
    const k = `${job.organization_id}|${job.idempotency_key}`;
    if (this.keys.has(k)) throw Object.assign(new Error("duplicate"), { code: "23505" });
    this.keys.add(k);
    const id = `00000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    this.jobs.push({ id, ...job, status: "running", created_at: "2026-12-11T10:00:00Z", records_written: 0 });
    return { id };
  }
  async writeBatch(jobId: string, dataset: CanonicalDataset, _o: string, records: unknown[]) {
    if (this.failWrite) throw new Error("FORBIDDEN");
    this.written.push({ jobId, dataset, count: records.length });
    return { received: records.length, inserted: records.length, alreadyPresent: 0 };
  }
  async finishJob(jobId: string, patch: any) { Object.assign(this.jobs.find((j) => j.id === jobId)!, patch); }
  async listJobs(hotelId: string) { return this.jobs.filter((j) => j.hotel_id === hotelId); }
  async getJob(hotelId: string, jobId: string) { return this.jobs.find((j) => j.hotel_id === hotelId && j.id === jobId) ?? null; }
  async reconciliation() { return { reservations: { discrepancies: [] } }; }
}

function ctx(store: MemoryStore, role = "revenue_manager"): ApiContext {
  return { profile: { id: "user-1", role }, loadHotel: async (id) => (id === HOTEL.id ? HOTEL : null), store, now: () => new Date("2026-12-11T10:00:00Z") };
}

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): ApiRequest {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const [p, q] = path.split("?");
  return { method, path: p, searchParams: new URLSearchParams(q ?? ""), headers: { get: (n) => h.get(n.toLowerCase()) ?? null }, readJson: async () => body };
}

const ingestPath = (ds: string) => `/v1/hotels/${HOTEL.id}/ingest/${ds}`;
const demandBody = (index = 70) => ({ sourceSystem: "other_rate_shopper", observedAt: "2026-12-11T06:00:00Z", records: [{ stay_date: "2027-01-15", demand_index: index }] });

test("POST ingest writes through the canonical port and records a sync run", async () => {
  const store = new MemoryStore();
  const res = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody(), { "X-Flowtym-Client": "n8n" }), ctx(store));
  assert.equal(res.status, 201);
  assert.equal(res.body.inserted, 1);
  assert.equal(res.body.replayed, false);
  assert.equal(store.jobs[0].job_type, "n8n_import:market_demand");
  assert.equal(store.jobs[0].status, "completed");
  const runs = await handleIntegrationApi(req("GET", `/v1/hotels/${HOTEL.id}/sync-runs`), ctx(store));
  assert.equal((runs.body.data as any[])[0].transport, "n8n");
});

test("idempotency: same content replays without writing; same key with other content is a 409", async () => {
  const store = new MemoryStore();
  const first = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody(), { "Idempotency-Key": "n8n-run-000123" }), ctx(store));
  const again = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody(), { "Idempotency-Key": "n8n-run-000123" }), ctx(store));
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  assert.equal(again.body.jobId, first.body.jobId);
  assert.equal(store.written.length, 1);
  const conflict = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody(71), { "Idempotency-Key": "n8n-run-000123" }), ctx(store));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, "IDEMPOTENCY_KEY_REUSED");
  // Sans clé : l'empreinte du contenu sert de clé.
  const noKey1 = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody(80)), ctx(store));
  const noKey2 = await handleIntegrationApi(req("POST", ingestPath("market_demand"), { ...demandBody(80), records: [...demandBody(80).records] }), ctx(store));
  assert.equal(noKey1.status, 201);
  assert.equal(noKey2.body.replayed, true);
  // Un en-tête Idempotency-Key vide (n8n sans runKey) vaut absence de clé.
  const emptyKey = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody(80), { "Idempotency-Key": "" }), ctx(store));
  assert.equal(emptyKey.body.replayed, true);
});

test("invalid batch is refused entirely by default (422, nothing written); skip_invalid writes the valid lines", async () => {
  const store = new MemoryStore();
  const body = { ...demandBody(), records: [{ stay_date: "2027-01-15", demand_index: 70 }, { stay_date: "2027-01-16", demand_index: 140 }] };
  const refused = await handleIntegrationApi(req("POST", ingestPath("market_demand"), body), ctx(store));
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error, "VALIDATION_FAILED");
  assert.equal(store.jobs.length, 0);
  const skipped = await handleIntegrationApi(req("POST", ingestPath("market_demand"), { ...body, options: { onInvalid: "skip_invalid" } }), ctx(store));
  assert.equal(skipped.status, 201);
  assert.equal(skipped.body.accepted, 1);
  assert.equal(skipped.body.rejected, 1);
  assert.equal(store.jobs[0].records_rejected, 1);
});

test("dry run validates without creating a job", async () => {
  const store = new MemoryStore();
  const res = await handleIntegrationApi(req("POST", ingestPath("market_demand"), { ...demandBody(), options: { dryRun: true } }), ctx(store));
  assert.equal(res.status, 200);
  assert.equal(res.body.dryRun, true);
  assert.equal(store.jobs.length, 0);
});

test("request guards: role, dataset, source, observedAt, size, idempotency key, unknown hotel", async () => {
  const store = new MemoryStore();
  const call = (r: ApiRequest, role?: string) => handleIntegrationApi(r, ctx(store, role));
  assert.equal((await call(req("POST", ingestPath("market_demand"), demandBody()), "viewer")).status, 403);
  assert.equal((await call(req("POST", ingestPath("rates"), demandBody()))).body.error, "UNKNOWN_DATASET");
  assert.equal((await call(req("POST", ingestPath("market_demand"), { ...demandBody(), sourceSystem: "Topsys PMS" }))).body.error, "INVALID_SOURCE_SYSTEM");
  assert.equal((await call(req("POST", ingestPath("market_demand"), { ...demandBody(), sourceSystem: "manual" }))).body.error, "INVALID_SOURCE_SYSTEM");
  assert.equal((await call(req("POST", ingestPath("market_demand"), { ...demandBody(), observedAt: "2026-12-11" }))).body.error, "INVALID_OBSERVED_AT");
  assert.equal((await call(req("POST", ingestPath("market_demand"), { ...demandBody(), observedAt: "2026-12-12T10:00:00Z" }))).body.error, "INVALID_OBSERVED_AT");
  const big = { ...demandBody(), records: Array.from({ length: 5001 }, (_, i) => ({ stay_date: "2027-01-15", demand_index: i % 100 })) };
  assert.equal((await call(req("POST", ingestPath("market_demand"), big))).status, 413);
  assert.equal((await call(req("POST", ingestPath("market_demand"), demandBody(), { "Idempotency-Key": "court" }))).body.error, "INVALID_IDEMPOTENCY_KEY");
  assert.equal((await call(req("POST", ingestPath("market_demand"), { ...demandBody(), connectorId: "apaleo_pms_read" }))).body.error, "INVALID_CONNECTOR");
  assert.equal((await call(req("GET", `/v1/hotels/22222222-2222-4222-8222-222222222222/sync-runs`))).status, 404);
  assert.equal(store.jobs.length, 0);
});

test("integration role: may ingest and follow its sync runs, may not read reconciliation", async () => {
  const store = new MemoryStore();
  const call = (r: ApiRequest) => handleIntegrationApi(r, ctx(store, "integration"));
  const res = await call(req("POST", ingestPath("market_demand"), demandBody(), { "X-Flowtym-Client": "n8n" }));
  assert.equal(res.status, 201);
  assert.equal((await call(req("GET", `/v1/hotels/${HOTEL.id}/sync-runs`))).status, 200);
  assert.equal((await call(req("GET", `/v1/hotels/${HOTEL.id}/connectivity-status`))).status, 200);
  const rec = await call(req("GET", `/v1/hotels/${HOTEL.id}/reconciliation?from=2027-01-01&to=2027-01-31`));
  assert.equal(rec.status, 403);
  assert.equal(rec.body.error, "FORBIDDEN");
  // Un hôtel non rattaché est invisible (la RLS ne le renvoie pas) : 404, comme un hôtel inexistant.
  assert.equal((await call(req("POST", `/v1/hotels/22222222-2222-4222-8222-222222222222/ingest/market_demand`, demandBody()))).status, 404);
});

test("database rate limit on ingestion jobs is reported as 429, without writing", async () => {
  const store = new MemoryStore();
  store.createJob = async () => { throw new Error("RATE_LIMITED"); };
  const res = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody()), ctx(store, "integration"));
  assert.equal(res.status, 429);
  assert.equal(res.body.error, "RATE_LIMITED");
  assert.equal(store.written.length, 0);
});

test("a write failure closes the job as failed and is reported, never as success", async () => {
  const store = new MemoryStore();
  store.failWrite = true;
  const res = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody()), ctx(store));
  assert.equal(res.status, 502);
  assert.equal(store.jobs[0].status, "failed");
  const retry = await handleIntegrationApi(req("POST", ingestPath("market_demand"), demandBody()), ctx(store));
  assert.equal(retry.body.error, "PREVIOUS_ATTEMPT_NOT_COMPLETED");
});

test("GET connectors exposes maturity and declares no outbound rate write", async () => {
  const res = await handleIntegrationApi(req("GET", "/v1/connectors"), ctx(new MemoryStore(), "viewer"));
  assert.equal(res.status, 200);
  assert.equal(res.body.outboundRateWrite, "absent");
  assert.ok((res.body.connectors as any[]).some((c) => c.id === "apaleo_pms_read" && c.maturity === "simulated"));
});

test("reconciliation validates its date range", async () => {
  const store = new MemoryStore();
  assert.equal((await handleIntegrationApi(req("GET", `/v1/hotels/${HOTEL.id}/reconciliation?from=2027-01-01&to=2027-06-01`), ctx(store))).body.error, "RANGE_TOO_LARGE");
  assert.equal((await handleIntegrationApi(req("GET", `/v1/hotels/${HOTEL.id}/reconciliation?from=2027-01-01&to=2027-01-31`), ctx(store))).status, 200);
});
