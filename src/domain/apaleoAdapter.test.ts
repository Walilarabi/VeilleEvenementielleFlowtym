/**
 * Adaptateur Apaleo (lecture seule) testé sur RÉPONSES SIMULÉES uniquement.
 * Aucun appel réseau : `fetch` est remplacé. Ce test ne prouve que la
 * conversion et la pagination, pas la conformité à l'API réelle.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ApaleoReservationSource, mapApaleoReservation, type ApaleoReservation } from "../../supabase/functions/revenue-api/_shared/connectivity/adapters/apaleo";
import { validateCanonicalBatch } from "../../supabase/functions/revenue-api/_shared/connectivity/canonical";

const SIMULATED: ApaleoReservation = {
  id: "SIMUL-1", bookingId: "SIMUL", status: "Confirmed",
  arrival: "2027-01-15T15:00:00+01:00", departure: "2027-01-17T11:00:00+01:00",
  created: "2026-11-20T10:00:00+01:00", modified: "2026-11-21T10:00:00+01:00",
  adults: 2, childrenAges: [6], channelCode: "ChannelManager", source: "Booking.com", externalCode: "OTA-5521",
  unitGroup: { id: "SIM-DBL", code: "DBL", name: "Double" }, ratePlan: { id: "SIM-BAR", code: "BAR", name: "Best" },
  marketSegment: { code: "OTA" }, totalGrossAmount: { amount: 286, currency: "EUR" },
  timeSlices: [{ baseAmount: { grossAmount: 143, netAmount: 130, currency: "EUR" } }, { baseAmount: { grossAmount: 143, netAmount: 130, currency: "EUR" } }],
  property: { id: "SIMPROP" },
  // Champs personnels présents dans une vraie réponse : l'adaptateur ne doit pas les lire.
  ...({ primaryGuest: { firstName: "Simulé", lastName: "Client", email: "client@example.invalid" }, booker: { lastName: "Simulé" } } as object),
};

test("maps an Apaleo reservation to a valid canonical record with net revenue and no personal data", () => {
  const m = mapApaleoReservation(SIMULATED);
  assert.ok("record" in m);
  const r = m.record;
  assert.equal(r.status, "confirmed");
  assert.equal(r.arrival_date, "2027-01-15");
  assert.equal(r.departure_date, "2027-01-17");
  assert.equal(r.room_revenue, 260);
  assert.equal(r.revenue_basis, "net_of_tax");
  assert.equal(r.channel_reference, "OTA-5521");
  assert.equal(r.guests_count, 3);
  assert.equal(r.room_type_label, "DBL");
  assert.ok(!JSON.stringify(r).includes("Client") && !JSON.stringify(r).includes("example.invalid"));
  assert.equal(validateCanonicalBatch("reservations", [r]).valid.length, 1);
});

test("status mapping, gross fallback, unknown statuses and day-use are reported, not guessed", () => {
  const map = (over: Partial<ApaleoReservation>) => mapApaleoReservation({ ...SIMULATED, ...over });
  const cancelled = map({ status: "Canceled", cancellationTime: "2026-12-01T08:00:00Z" });
  assert.ok("record" in cancelled && cancelled.record.status === "cancelled" && cancelled.record.cancelled_at === "2026-12-01T08:00:00.000Z");
  const inHouse = map({ status: "InHouse" });
  assert.ok("record" in inHouse && inHouse.record.status === "confirmed");
  const noSlices = map({ timeSlices: null });
  assert.ok("record" in noSlices && noSlices.record.revenue_basis === "gross" && noSlices.record.room_revenue === 286);
  assert.deepEqual(map({ status: "Waitlisted" }), { skipped: "statut Apaleo inconnu « Waitlisted »" });
  assert.ok("skipped" in map({ departure: "2027-01-15T18:00:00+01:00" }));
});

type Call = { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } };
function fakeFetch(pages: ApaleoReservation[][], calls: Call[]) {
  return async (url: string, init?: Call["init"]) => {
    calls.push({ url, init });
    if (url.endsWith("/connect/token")) return { ok: true, status: 200, json: async () => ({ access_token: "SIMULATED-TOKEN" }), text: async () => "" };
    const page = Number(new URL(url).searchParams.get("pageNumber"));
    const list = pages[page - 1];
    if (!list) return { ok: true, status: 204, json: async () => ({}), text: async () => "" };
    return { ok: true, status: 200, json: async () => ({ reservations: list, count: pages.flat().length }), text: async () => "" };
  };
}

test("pull: client credentials, read-only GETs, pagination, stay window then incremental cursor", async () => {
  const calls: Call[] = [];
  const pages = [[SIMULATED, { ...SIMULATED, id: "SIMUL-2" }], [{ ...SIMULATED, id: "SIMUL-3", status: "Waitlisted" }]];
  const source = new ApaleoReservationSource(
    { propertyId: "SIMPROP", clientId: "id", clientSecret: "secret", identityBaseUrl: "https://identity.invalid", apiBaseUrl: "https://api.invalid", pageSize: 2 },
    fakeFetch(pages, calls), () => new Date("2026-12-11T06:00:00Z"),
  );
  const res = await source.pull({}, { from: "2027-01-01", to: "2027-03-31" });
  assert.equal(res.batches.length, 1);
  assert.equal(res.batches[0].records.length, 2);
  assert.equal(res.batches[0].sourceSystem, "apaleo");
  assert.equal(res.batches[0].observedAt, "2026-12-11T06:00:00.000Z");
  assert.deepEqual(res.skipped, [{ sourceId: "SIMUL-3", reason: "statut Apaleo inconnu « Waitlisted »" }]);
  const reads = calls.filter((c) => c.url.includes("/booking/v1/reservations"));
  assert.ok(reads.every((c) => c.init?.method === "GET"), "lecture seule");
  assert.equal(new URL(reads[0].url).searchParams.get("dateFilter"), "Stay");
  assert.equal(calls[0].init?.headers?.Authorization, `Basic ${btoa("id:secret")}`);
  assert.equal(res.nextCursor.modifiedSince, "2026-12-11T06:00:00.000Z");

  const calls2: Call[] = [];
  const again = new ApaleoReservationSource(
    { propertyId: "SIMPROP", clientId: "id", clientSecret: "secret", identityBaseUrl: "https://identity.invalid", apiBaseUrl: "https://api.invalid" },
    fakeFetch([], calls2), () => new Date("2026-12-11T07:00:00Z"),
  );
  const inc = await again.pull(res.nextCursor, { from: "2027-01-01", to: "2027-03-31" });
  const q = new URL(calls2[1].url).searchParams;
  assert.equal(q.get("dateFilter"), "Modification");
  assert.equal(q.get("from"), "2026-12-11T06:00:00.000Z");
  assert.equal(inc.batches.length, 0);
});

test("pull fails loudly on auth or read errors (no partial silent success)", async () => {
  const failing = async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => "" });
  const s = new ApaleoReservationSource({ propertyId: "P", clientId: "i", clientSecret: "s", identityBaseUrl: "https://identity.invalid", apiBaseUrl: "https://api.invalid" }, failing);
  await assert.rejects(() => s.pull({}, { from: "2027-01-01", to: "2027-01-31" }), /APALEO_AUTH_FAILED 401/);
});
