/**
 * Génération de la spécification OpenAPI 3.1 de l'API d'intégration v1 à partir
 * des descripteurs canoniques (canonical.ts) et du registre. Le fichier
 * docs/api/flowtym-integration-v1.openapi.json est produit par
 * `npx tsx scripts/generate-openapi.ts` ; un test de contrat échoue si le
 * fichier commité diffère de cette génération.
 */
import { CANONICAL_DATASETS, CANONICAL_SCHEMAS, type CanonicalField } from "./canonical.ts";
import { MATURITY_LEVELS } from "./registry.ts";
import { API_VERSION, MAX_RECORDS_PER_REQUEST } from "./integrationApi.ts";

type Json = Record<string, unknown>;

function fieldSchema(f: CanonicalField): Json {
  const nullable = (t: string) => (f.required ? t : [t, "null"]);
  const base: Json = { description: f.description };
  switch (f.type) {
    case "string": Object.assign(base, { type: nullable("string") }, f.minLength !== undefined ? { minLength: f.minLength } : {}, f.maxLength !== undefined ? { maxLength: f.maxLength } : {}); break;
    case "date": Object.assign(base, { type: nullable("string"), format: "date" }); break;
    case "datetime": Object.assign(base, { type: nullable("string"), format: "date-time" }); break;
    case "integer":
    case "number":
      Object.assign(base, { type: nullable(f.type) },
        f.min !== undefined ? { minimum: f.min } : {}, f.exclusiveMin !== undefined ? { exclusiveMinimum: f.exclusiveMin } : {},
        f.max !== undefined ? { maximum: f.max } : {}, f.exclusiveMax !== undefined ? { exclusiveMaximum: f.exclusiveMax } : {});
      break;
    case "boolean": Object.assign(base, { type: nullable("boolean") }); break;
    case "enum": Object.assign(base, { type: nullable("string"), enum: f.required ? [...(f.enumValues ?? [])] : [...(f.enumValues ?? []), null] }); break;
    case "currency": Object.assign(base, { type: nullable("string"), pattern: "^[A-Z]{3}$" }); break;
    case "object": Object.assign(base, { type: nullable("object") }); break;
  }
  return base;
}

const EXAMPLES: Record<string, Json[]> = {
  reservations: [{
    reservation_key: "SYNTH-1001#1", external_reservation_id: "SYNTH-1001", channel_reference: "OTA-778899", status: "confirmed",
    booked_at: "2026-11-20T09:15:00Z", arrival_date: "2027-01-15", departure_date: "2027-01-17", rooms_count: 1, guests_count: 2,
    room_type_label: "DBL", rate_plan_label: "BAR", channel: "Booking.com", segment: "OTA", room_revenue: 260, revenue_basis: "net_of_tax", currency: "EUR",
  }],
  daily_performance: [{ stay_date: "2027-01-15", total_rooms: 45, out_of_order_rooms: 1, rooms_sold: 31, room_revenue: 4030, current_bar: 149 }],
  competitor_rates: [
    { competitor_name: "Hôtel Synthétique Concurrent A", stay_date: "2027-01-15", availability_status: "available", rate_amount: 159, los_nights: 1, guests_count: 2, channel: "brand.com", currency: "EUR" },
    { competitor_name: "Hôtel Synthétique Concurrent B", stay_date: "2027-01-15", availability_status: "sold_out" },
  ],
  market_demand: [{ stay_date: "2027-01-15", demand_index: 72 }],
  budget_targets: [{ granularity: "month", period_start: "2027-01-01", rooms_sold_target: 1050, adr_target: 135, room_revenue_target: 141750 }],
};

export const OPENAPI_EXAMPLES = EXAMPLES;

export function buildOpenApiSpec(): Json {
  const recordSchemas: Json = {};
  for (const id of CANONICAL_DATASETS) {
    const s = CANONICAL_SCHEMAS[id];
    recordSchemas[`${id}_record`] = {
      type: "object",
      description: s.description + (s.requireOneOf ? ` Au moins un champ parmi : ${s.requireOneOf.join(", ")}.` : ""),
      additionalProperties: false,
      required: s.fields.filter((f) => f.required).map((f) => f.key),
      properties: Object.fromEntries(s.fields.map((f) => [f.key, fieldSchema(f)])),
      ...(s.requireOneOf ? { "x-flowtym-require-one-of": s.requireOneOf } : {}),
    };
  }
  const ingestPaths: Json = {};
  for (const id of CANONICAL_DATASETS) {
    ingestPaths[`/v1/hotels/{hotelId}/ingest/${id}`] = {
      post: {
        operationId: `ingest_${id}`,
        summary: `Envoyer un lot « ${id} »`,
        description: "Valide le lot, puis l'écrit via le port canonique (RPC ingest_normalized_rows) sous les droits de l'appelant. Idempotent : même contenu (ou même Idempotency-Key et même contenu) = même job, rien n'est réécrit.",
        tags: ["Ingestion"],
        parameters: [
          { $ref: "#/components/parameters/HotelId" },
          { $ref: "#/components/parameters/IdempotencyKey" },
          { $ref: "#/components/parameters/FlowtymClient" },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object", additionalProperties: false, required: ["sourceSystem", "observedAt", "records"],
                properties: {
                  sourceSystem: { $ref: "#/components/schemas/SourceSystem" },
                  observedAt: { type: "string", format: "date-time", description: "Instant d'extraction dans la source, avec fuseau. Pas l'instant d'envoi." },
                  connectorId: { type: "string", enum: ["integration_api_v1"], default: "integration_api_v1" },
                  options: { $ref: "#/components/schemas/IngestOptions" },
                  records: { type: "array", minItems: 1, maxItems: MAX_RECORDS_PER_REQUEST, items: { $ref: `#/components/schemas/${id}_record` } },
                },
              },
              example: { sourceSystem: id === "competitor_rates" || id === "market_demand" ? "other_rate_shopper" : id === "budget_targets" ? "spreadsheet" : "topsys", observedAt: "2026-12-11T06:00:00Z", records: EXAMPLES[id] },
            },
          },
        },
        responses: {
          "200": { description: "Rejeu (replayed=true) ou validation seule (options.dryRun=true) : rien n'a été écrit.", content: { "application/json": { schema: { $ref: "#/components/schemas/IngestResult" } } } },
          "201": { description: "Lot écrit.", content: { "application/json": { schema: { $ref: "#/components/schemas/IngestResult" } } } },
          "400": { $ref: "#/components/responses/Error" },
          "401": { $ref: "#/components/responses/Error" },
          "403": { $ref: "#/components/responses/Error" },
          "404": { $ref: "#/components/responses/Error" },
          "409": { $ref: "#/components/responses/Error" },
          "413": { $ref: "#/components/responses/Error" },
          "422": { $ref: "#/components/responses/ValidationFailed" },
          "429": { $ref: "#/components/responses/Error" },
          "500": { $ref: "#/components/responses/Error" },
          "502": { $ref: "#/components/responses/Error" },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "FLOWTYM RMS — API d'intégration",
      version: `${API_VERSION}.0.0`,
      description: "API poussée du FLOWTYM Connectivity Hub : n8n, scripts et partenaires déposent des données canoniques ; FLOWTYM ne renvoie jamais de tarif vers un système externe. Spécification générée depuis supabase/functions/revenue-api/_shared/connectivity/canonical.ts. État : testée en contrat sur stockage simulé, Edge Function non déployée.",
    },
    servers: [{ url: "https://{projectRef}.supabase.co/functions/v1/revenue-api", variables: { projectRef: { default: "your-project-ref" } } }],
    security: [{ supabaseJwt: [], supabaseApiKey: [] }],
    tags: [
      { name: "Ingestion", description: "Dépôt de données canoniques (réservations, performance, tarifs concurrents, demande, budget)." },
      { name: "Synchronisation", description: "Historique et état des flux, tous transports confondus." },
      { name: "Réconciliation", description: "Écarts entre sources, signalés et jamais corrigés automatiquement." },
      { name: "Registre", description: "Connecteurs, maturité prouvée, politique de priorité des sources." },
    ],
    paths: {
      "/v1/connectors": {
        get: {
          operationId: "list_connectors", tags: ["Registre"], summary: "Registre des connecteurs, maturité prouvée, politique de priorité des sources",
          responses: { "200": { description: "Registre", content: { "application/json": { schema: { $ref: "#/components/schemas/ConnectorsResponse" } } } }, "401": { $ref: "#/components/responses/Error" } },
        },
      },
      ...ingestPaths,
      "/v1/hotels/{hotelId}/sync-runs": {
        get: {
          operationId: "list_sync_runs", tags: ["Synchronisation"], summary: "Historique de synchronisation (tous transports : fichier, saisie, API, n8n)",
          parameters: [
            { $ref: "#/components/parameters/HotelId" },
            { name: "dataset", in: "query", schema: { type: "string", enum: [...CANONICAL_DATASETS] } },
            { name: "sourceSystem", in: "query", schema: { $ref: "#/components/schemas/SourceSystem" } },
            { name: "status", in: "query", schema: { type: "string", enum: ["queued", "running", "completed", "partial", "failed", "cancelled"] } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: { "200": { description: "Historique", content: { "application/json": { schema: { type: "object", required: ["ok", "apiVersion", "data"], properties: { ok: { const: true }, apiVersion: { const: API_VERSION }, hotelId: { type: "string" }, data: { type: "array", items: { $ref: "#/components/schemas/SyncRun" } } } } } } }, "404": { $ref: "#/components/responses/Error" } },
        },
      },
      "/v1/hotels/{hotelId}/sync-runs/{jobId}": {
        get: {
          operationId: "get_sync_run", tags: ["Synchronisation"], summary: "Détail d'une synchronisation, avec ses anomalies",
          parameters: [{ $ref: "#/components/parameters/HotelId" }, { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } }],
          responses: { "200": { description: "Synchronisation" }, "404": { $ref: "#/components/responses/Error" } },
        },
      },
      "/v1/hotels/{hotelId}/connectivity-status": {
        get: {
          operationId: "get_connectivity_status", tags: ["Synchronisation"], summary: "État de chaque flux (source × jeu de données) : dernier succès, fraîcheur, dernier échec",
          parameters: [{ $ref: "#/components/parameters/HotelId" }],
          responses: { "200": { description: "État des flux" }, "404": { $ref: "#/components/responses/Error" } },
        },
      },
      "/v1/hotels/{hotelId}/reconciliation": {
        get: {
          operationId: "get_reconciliation", tags: ["Réconciliation"], summary: "Écarts entre sources (réservations PMS / channel manager, carnet, tarifs concurrents)",
          parameters: [
            { $ref: "#/components/parameters/HotelId" },
            { name: "from", in: "query", required: true, schema: { type: "string", format: "date" } },
            { name: "to", in: "query", required: true, schema: { type: "string", format: "date" }, description: "92 jours au plus après from" },
          ],
          responses: { "200": { description: "Rapport de réconciliation" }, "400": { $ref: "#/components/responses/Error" }, "403": { $ref: "#/components/responses/Error" }, "404": { $ref: "#/components/responses/Error" } },
        },
      },
    },
    components: {
      securitySchemes: {
        supabaseJwt: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "Jeton d'accès Supabase d'un compte d'intégration dédié (rôle « integration », rattaché aux seuls hôtels qu'il alimente ; à défaut revenue manager ou administrateur). Obtenu par POST /auth/v1/token?grant_type=password." },
        supabaseApiKey: { type: "apiKey", in: "header", name: "apikey", description: "Clé publique (anon / publishable) du projet Supabase. Jamais la clé service." },
      },
      parameters: {
        HotelId: { name: "hotelId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        IdempotencyKey: { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", pattern: "^[A-Za-z0-9_.:-]{8,128}$" }, description: "Facultatif. Sans clé, l'empreinte du contenu sert de clé. Même clé + contenu différent = 409." },
        FlowtymClient: { name: "X-Flowtym-Client", in: "header", required: false, schema: { type: "string", enum: ["n8n", "api"] }, description: "Transport inscrit dans l'historique (n8n ou api)." },
      },
      responses: {
        Error: { description: "Erreur", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        ValidationFailed: { description: "Lot refusé, rien n'a été écrit", content: { "application/json": { schema: { $ref: "#/components/schemas/ValidationFailed" } } } },
      },
      schemas: {
        ...recordSchemas,
        SourceSystem: { type: "string", pattern: "^[a-z0-9_]{2,40}$", description: "Système qui a produit la donnée (topsys, apaleo, dedge, lighthouse, spreadsheet…). « manual » est réservé à l'application." },
        IngestOptions: {
          type: "object", additionalProperties: false,
          properties: {
            onInvalid: { type: "string", enum: ["reject_batch", "skip_invalid"], default: "reject_batch", description: "reject_batch : une ligne invalide fait refuser tout le lot. skip_invalid : les lignes valides sont écrites, les autres listées." },
            dryRun: { type: "boolean", default: false, description: "Valider sans écrire." },
          },
        },
        Issue: { type: "object", required: ["index", "code", "message"], properties: { index: { type: "integer" }, field: { type: "string" }, code: { type: "string" }, message: { type: "string" } } },
        IngestResult: {
          type: "object", required: ["ok", "apiVersion", "dataset", "sourceSystem", "observedAt", "received", "accepted", "rejected"],
          properties: {
            ok: { const: true }, apiVersion: { const: API_VERSION }, replayed: { type: "boolean" }, dryRun: { type: "boolean" },
            jobId: { type: "string", format: "uuid" }, idempotencyKey: { type: ["string", "null"] }, fingerprint: { type: "string" },
            dataset: { type: "string", enum: [...CANONICAL_DATASETS] }, sourceSystem: { type: "string" }, observedAt: { type: "string" },
            received: { type: "integer" }, accepted: { type: "integer" }, rejected: { type: "integer" },
            inserted: { type: "integer" }, alreadyPresent: { type: ["integer", "null"] },
            issues: { type: "array", items: { $ref: "#/components/schemas/Issue" } }, issuesTotal: { type: "integer" },
          },
        },
        Error: {
          type: "object", required: ["ok", "apiVersion", "error", "message"],
          properties: { ok: { const: false }, apiVersion: { const: API_VERSION }, error: { type: "string" }, message: { type: "string" }, jobId: { type: "string" } },
        },
        ValidationFailed: {
          allOf: [{ $ref: "#/components/schemas/Error" }, {
            type: "object", required: ["received", "accepted", "rejected", "issues"],
            properties: { received: { type: "integer" }, accepted: { type: "integer" }, rejected: { type: "integer" }, issues: { type: "array", items: { $ref: "#/components/schemas/Issue" } }, issuesTotal: { type: "integer" } },
          }],
        },
        SyncRun: {
          type: "object",
          required: ["id", "sourceSystem", "transport", "status", "createdAt", "recordsRead", "recordsWritten", "recordsRejected", "reverted"],
          properties: {
            id: { type: "string" }, sourceSystem: { type: "string" }, dataset: { type: ["string", "null"] },
            transport: { type: "string", enum: ["file", "manual", "api", "n8n", "pull", "dedicated_import", "other"] },
            connectorId: { type: ["string", "null"] }, status: { type: "string" }, observedAt: { type: ["string", "null"] },
            createdAt: { type: "string" }, finishedAt: { type: ["string", "null"] }, recordsRead: { type: "integer" },
            recordsWritten: { type: "integer" }, recordsRejected: { type: "integer" }, alreadyPresent: { type: ["integer", "null"] },
            errorSummary: { type: ["string", "null"] }, reverted: { type: "boolean" },
          },
        },
        ConnectorsResponse: {
          type: "object", required: ["ok", "connectors", "outboundRateWrite"],
          properties: {
            ok: { const: true }, apiVersion: { const: API_VERSION },
            connectors: { type: "array", items: { type: "object", required: ["id", "maturity", "reads", "rateWrite"], properties: { id: { type: "string" }, maturity: { type: "string", enum: [...MATURITY_LEVELS] }, reads: { type: "array", items: { type: "string" } }, rateWrite: { type: "string", enum: ["absent", "documented_not_implemented"] } } } },
            outboundRateWrite: { const: "absent" },
          },
        },
      },
    },
  };
}
