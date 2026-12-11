/**
 * Adaptateur Apaleo PMS — LECTURE SEULE des réservations.
 *
 * MATURITÉ : « simulated ». Testé uniquement sur des réponses simulées
 * (src/domain/apaleoAdapter.test.ts). Jamais exécuté contre l'API Apaleo :
 * aucun compte développeur n'est ouvert et l'hôte n'est pas joignable depuis
 * l'environnement de développement. Aucune route ne déclenche cet adaptateur.
 *
 * Sources du contrat (consultées le 11/12/2026) :
 * - liste des routes Booking API v1 (GET /booking/v1/reservations) :
 *   https://api.apaleo.com/swagger/index.html?urls.primaryName=Booking+V1
 * - OAuth 2 client credentials (intégration privée) :
 *   https://apaleo.dev/guides/oauth-connection/client-credentials-grant.md
 * - modèle ReservationItemModel (statuts Confirmed, InHouse, CheckedOut,
 *   Canceled, NoShow ; timeSlices[].baseAmount.netAmount…) lu dans un client
 *   communautaire généré depuis le swagger (github.com/omniboost/go-apaleo,
 *   types.go). SOURCE SECONDAIRE : à confirmer sur la sandbox avant tout usage.
 *
 * Données personnelles : primaryGuest, booker, additionalGuests, company,
 * paymentAccount, comment, guestComment ne sont jamais lus ni conservés.
 * Aucune méthode d'écriture (PATCH, POST, PUT) n'est implémentée.
 */
import type { CanonicalRecord } from "../canonical.ts";
import type { CanonicalBatch, PullResult, PullSourcePort, SyncCursor } from "../ports.ts";

export interface ApaleoMoney { amount?: number | null; currency?: string | null }
export interface ApaleoAmount { grossAmount?: number | null; netAmount?: number | null; currency?: string | null }
export interface ApaleoEmbedded { id?: string | null; code?: string | null; name?: string | null }

/** Champs d'une réservation Apaleo lus par l'adaptateur (sous-ensemble non personnel). */
export interface ApaleoReservation {
  id: string;
  bookingId?: string | null;
  status: string;
  arrival: string;
  departure: string;
  created?: string | null;
  modified?: string | null;
  cancellationTime?: string | null;
  adults?: number | null;
  childrenAges?: number[] | null;
  channelCode?: string | null;
  source?: string | null;
  externalCode?: string | null;
  unitGroup?: ApaleoEmbedded | null;
  ratePlan?: ApaleoEmbedded | null;
  marketSegment?: ApaleoEmbedded | null;
  totalGrossAmount?: ApaleoMoney | null;
  timeSlices?: { serviceDate?: string | null; baseAmount?: ApaleoAmount | null }[] | null;
  property?: ApaleoEmbedded | null;
}

const STATUS_MAP: Record<string, string> = {
  Confirmed: "confirmed",
  InHouse: "confirmed",
  CheckedOut: "checked_out",
  Canceled: "cancelled",
  NoShow: "no_show",
};

/** Date locale de l'hôtel : Apaleo renvoie arrival/departure avec le décalage de l'hôtel, la partie date fait foi. */
function localDate(value: string | null | undefined): string | null {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

function isoOrNull(value: string | null | undefined): string | null {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return new Date(Date.parse(value)).toISOString();
}

export type ApaleoMapping = { record: CanonicalRecord } | { skipped: string };

/**
 * Convertit une réservation Apaleo en observation canonique.
 * CA : somme des montants hors taxes des nuits (timeSlices[].baseAmount.netAmount)
 * si chaque nuit en a un dans une même devise ; sinon montant TTC total déclaré
 * `gross` (l'ADR ne l'utilisera pas) ; sinon inconnu.
 */
export function mapApaleoReservation(r: ApaleoReservation): ApaleoMapping {
  const status = STATUS_MAP[r.status];
  if (!status) return { skipped: `statut Apaleo inconnu « ${r.status} »` };
  const arrival = localDate(r.arrival), departure = localDate(r.departure);
  if (!arrival || !departure) return { skipped: "dates d'arrivée ou de départ illisibles" };
  if (departure <= arrival) return { skipped: "départ non postérieur à l'arrivée (day-use non géré)" };

  let roomRevenue: number | null = null, basis = "unknown", currency: string | null = null;
  const slices = r.timeSlices ?? [];
  const nets = slices.map((s) => s.baseAmount?.netAmount);
  const currencies = new Set(slices.map((s) => s.baseAmount?.currency).filter(Boolean));
  if (slices.length > 0 && nets.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) && currencies.size <= 1) {
    roomRevenue = Math.round((nets as number[]).reduce((a, b) => a + b, 0) * 100) / 100;
    basis = "net_of_tax";
    currency = [...currencies][0] ?? r.totalGrossAmount?.currency ?? null;
  } else if (typeof r.totalGrossAmount?.amount === "number" && r.totalGrossAmount.amount >= 0) {
    roomRevenue = Math.round(r.totalGrossAmount.amount * 100) / 100;
    basis = "gross";
    currency = r.totalGrossAmount.currency ?? null;
  }
  const guests = (r.adults ?? 0) + (r.childrenAges?.length ?? 0);
  const record: CanonicalRecord = {
    reservation_key: r.id,
    external_reservation_id: r.id,
    channel_reference: r.externalCode ? String(r.externalCode) : null,
    status,
    booked_at: isoOrNull(r.created),
    source_updated_at: isoOrNull(r.modified),
    cancelled_at: status === "cancelled" ? isoOrNull(r.cancellationTime) : null,
    arrival_date: arrival,
    departure_date: departure,
    rooms_count: 1,
    guests_count: guests > 0 ? guests : null,
    room_type_label: r.unitGroup?.code ?? r.unitGroup?.name ?? null,
    rate_plan_label: r.ratePlan?.code ?? r.ratePlan?.name ?? null,
    channel: [r.channelCode, r.source].filter(Boolean).join(" / ") || null,
    segment: r.marketSegment?.code ?? r.marketSegment?.name ?? null,
    room_revenue: roomRevenue,
    revenue_basis: basis,
    currency: currency ? currency.toUpperCase() : null,
    raw_payload: {
      apaleoReservationId: r.id, apaleoBookingId: r.bookingId ?? null, apaleoStatus: r.status,
      propertyId: r.property?.id ?? null, unitGroupId: r.unitGroup?.id ?? null, ratePlanId: r.ratePlan?.id ?? null,
    },
  };
  return { record };
}

export interface ApaleoClientConfig {
  propertyId: string;
  clientId: string;
  clientSecret: string;
  /** https://identity.apaleo.com (production) — à confirmer pour la sandbox. */
  identityBaseUrl: string;
  /** https://api.apaleo.com */
  apiBaseUrl: string;
  pageSize?: number;
  /** Plafond de pages par synchronisation (protection contre une boucle). */
  maxPages?: number;
}

type FetchLike = (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

/**
 * Port de source tirée Apaleo. Lit les réservations dont le séjour chevauche la
 * fenêtre demandée (filtre « Stay »), page par page, avec timeSlices pour le CA
 * hors taxes. `fetch` est injecté : les tests fournissent des réponses simulées.
 */
export class ApaleoReservationSource implements PullSourcePort {
  readonly connectorId = "apaleo_pms_read";
  constructor(private readonly config: ApaleoClientConfig, private readonly fetchImpl: FetchLike, private readonly now: () => Date = () => new Date()) {}

  async token(): Promise<string> {
    const body = new URLSearchParams({ grant_type: "client_credentials" }).toString();
    const basic = btoa(`${this.config.clientId}:${this.config.clientSecret}`);
    const res = await this.fetchImpl(`${this.config.identityBaseUrl}/connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
      body,
    });
    if (!res.ok) throw new Error(`APALEO_AUTH_FAILED ${res.status}`);
    const data = await res.json() as { access_token?: string };
    if (!data.access_token) throw new Error("APALEO_AUTH_NO_TOKEN");
    return data.access_token;
  }

  async pull(cursor: SyncCursor, window: { from: string; to: string }): Promise<PullResult> {
    const observedAt = this.now().toISOString();
    const token = await this.token();
    const pageSize = this.config.pageSize ?? 200, maxPages = this.config.maxPages ?? 50;
    const records: CanonicalRecord[] = [];
    const skipped: { sourceId: string; reason: string }[] = [];
    for (let page = 1; page <= maxPages; page++) {
      // Chargement initial : séjours qui chevauchent la fenêtre (dateFilter=Stay).
      // Synchronisation incrémentale : réservations modifiées depuis le curseur (dateFilter=Modification).
      // Valeurs de dateFilter relevées dans une documentation tierce (Arrival, Departure, Stay, Creation,
      // Modification, Cancellation) : à confirmer sur la sandbox.
      const incremental = !!cursor.modifiedSince;
      const params = new URLSearchParams({
        propertyIds: this.config.propertyId,
        dateFilter: incremental ? "Modification" : "Stay",
        from: incremental ? (cursor.modifiedSince as string) : window.from,
        to: incremental ? observedAt : window.to,
        expand: "timeSlices", pageNumber: String(page), pageSize: String(pageSize),
      });
      const res = await this.fetchImpl(`${this.config.apiBaseUrl}/booking/v1/reservations?${params}`, {
        method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      if (res.status === 204) break; // Apaleo répond 204 quand la page est vide
      if (!res.ok) throw new Error(`APALEO_READ_FAILED ${res.status} page ${page}`);
      const data = await res.json() as { reservations?: ApaleoReservation[]; count?: number };
      const list = data.reservations ?? [];
      for (const r of list) {
        const m = mapApaleoReservation(r);
        if ("record" in m) records.push(m.record); else skipped.push({ sourceId: r.id, reason: m.skipped });
      }
      if (list.length < pageSize) break;
      if (page === maxPages) throw new Error("APALEO_TOO_MANY_PAGES : réduire la fenêtre de synchronisation");
    }
    const batches: CanonicalBatch[] = records.length ? [{ dataset: "reservations", sourceSystem: "apaleo", observedAt, records }] : [];
    return { batches, nextCursor: { modifiedSince: observedAt }, skipped };
  }
}
