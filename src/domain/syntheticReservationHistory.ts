/**
 * DONNÉES SYNTHÉTIQUES — générateur d'historique de réservations pour les tests de volume.
 * Aucune donnée réelle : identifiants préfixés « SYNTH- », hôtel et typologies fictifs.
 *
 * Simule des exports complets quotidiens d'un PMS (topsys) — chaque export réécrit toutes les
 * réservations connues, modifiées ou non, comme le fera un export D-EDGE « toutes réservations »
 * réinjecté chaque jour — et un export partiel d'un channel manager (d_edge) pour une partie
 * des réservations. Modifications, déplacements (y compris hors de la période), annulations,
 * changement de typologie et de montant sont inclus.
 */
import type { ReservationEventRow } from "../../supabase/functions/revenue-api/_shared/importedData.ts";

export const SYNTHETIC_ROOM_TYPES = ["SYNTH-RT-STD", "SYNTH-RT-SUP", "SYNTH-RT-DLX", "SYNTH-RT-JS"];

export interface SyntheticHistoryOptions {
  reservations: number;
  exports: number;
  /** Premier export (les suivants : +1 jour). */
  firstExportAt: string;
  /** Les arrivées s'étalent de firstExport - 20 j à firstExport + horizonDays. */
  horizonDays: number;
  seed?: number;
  /** Part des réservations aussi vues chez d_edge (0..1). */
  partialShare?: number;
}

function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);

interface State {
  key: string; ext: string; channelRef: string | null; status: ReservationEventRow["status"]; bookedAt: string;
  arrival: string; departure: string; rooms: number; roomType: string | null; revenue: number; updatedAt: string; partial: boolean;
}

export function generateSyntheticReservationHistory(options: SyntheticHistoryOptions): ReservationEventRow[] {
  const rnd = prng(options.seed ?? 42);
  const firstMs = Date.parse(options.firstExportAt);
  const firstDay = options.firstExportAt.slice(0, 10);
  const lastMs = firstMs + (options.exports - 1) * DAY;
  const states: State[] = [];
  for (let i = 0; i < options.reservations; i++) {
    const nights = 1 + Math.floor(rnd() * 5);
    const arrival = addDays(firstDay, Math.floor(rnd() * (options.horizonDays + 20)) - 20);
    // Réservée avant le premier export ou pendant la période d'exports.
    const bookedMs = firstMs - Math.floor(rnd() * 60) * DAY + Math.floor(rnd() * (lastMs - firstMs + DAY));
    const roomType = rnd() < 0.03 ? null : SYNTHETIC_ROOM_TYPES[Math.floor(rnd() * SYNTHETIC_ROOM_TYPES.length)];
    states.push({
      key: `SYNTH-R${i}`, ext: `SYNTH-${100000 + i}`, channelRef: rnd() < 0.6 ? `SYNTH-OTA-${i}` : null,
      status: "confirmed", bookedAt: new Date(bookedMs - 3600_000).toISOString(),
      arrival, departure: addDays(arrival, nights), rooms: rnd() < 0.05 ? 2 : 1, roomType,
      revenue: Math.round((90 + rnd() * 160) * nights * 100) / 100, updatedAt: new Date(bookedMs - 3600_000).toISOString(),
      partial: rnd() < (options.partialShare ?? 0.3),
    });
  }
  const out: ReservationEventRow[] = [];
  for (let x = 0; x < options.exports; x++) {
    const exportMs = firstMs + x * DAY;
    const observedAt = new Date(exportMs).toISOString();
    for (const s of states) {
      if (Date.parse(s.bookedAt) > exportMs) continue;
      // Modifications entre deux exports (après la réservation).
      if (x > 0 && s.status !== "cancelled") {
        const r = rnd();
        const changedAt = new Date(exportMs - Math.floor(rnd() * 20) * 3600_000).toISOString();
        if (r < 0.006) { s.status = "cancelled"; s.updatedAt = changedAt; }
        else if (r < 0.012) {
          // Déplacement, parfois loin (hors de la période interrogée).
          const shift = rnd() < 0.3 ? 120 + Math.floor(rnd() * 60) : Math.floor(rnd() * 14) - 7;
          const nights = Math.round((Date.parse(s.departure) - Date.parse(s.arrival)) / DAY);
          s.arrival = addDays(s.arrival, shift); s.departure = addDays(s.arrival, nights); s.updatedAt = changedAt;
        } else if (r < 0.016) { s.roomType = SYNTHETIC_ROOM_TYPES[Math.floor(rnd() * SYNTHETIC_ROOM_TYPES.length)]; s.updatedAt = changedAt; }
        else if (r < 0.02) { s.revenue = Math.round(s.revenue * (0.8 + rnd() * 0.4) * 100) / 100; s.updatedAt = changedAt; }
      }
      const base = {
        reservation_key: s.key, external_reservation_id: s.ext, status: s.status, booked_at: s.bookedAt,
        source_updated_at: s.updatedAt, cancelled_at: s.status === "cancelled" ? s.updatedAt : null,
        arrival_date: s.arrival, departure_date: s.departure, rooms_count: s.rooms, room_revenue: s.revenue,
        revenue_basis: "net_of_tax", currency: "EUR", segment: null, observed_at: observedAt, created_at: observedAt,
      };
      out.push({ ...base, source_system: "topsys", channel_reference: s.channelRef, room_type_id: s.roomType, channel: s.channelRef ? "ota" : "direct" } as ReservationEventRow);
      if (s.partial && s.channelRef) {
        out.push({ ...base, source_system: "d_edge", reservation_key: `SYNTH-DE-${s.key}`, external_reservation_id: s.channelRef,
          channel_reference: s.channelRef, room_type_id: null, channel: "ota", revenue_basis: "gross", observed_at: new Date(exportMs + 1800_000).toISOString(),
          created_at: new Date(exportMs + 1800_000).toISOString() } as ReservationEventRow);
      }
    }
  }
  return out;
}
