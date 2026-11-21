/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Service de géocodage Google Maps Platform pour établissements hôteliers.
 * Utilise google.maps.Geocoder (chargé via @vis.gl/react-google-maps) avec
 * repli Nominatim/vérification si l'API Geocoder est indisponible.
 */

export interface GeocodingResult {
  lat: number;
  lng: number;
  formattedAddress: string;
  city?: string;
  country?: string;
  locationType?: string;
  provider: 'google_maps_geocoder' | 'nominatim_fallback';
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function validateCoordinates(lat: number, lng: number): { valid: boolean; reason?: string } {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { valid: false, reason: 'Latitude ou longitude invalide (NaN).' };
  }
  if (lat < -90 || lat > 90) {
    return { valid: false, reason: 'La latitude doit être comprise entre -90° et +90°.' };
  }
  if (lng < -180 || lng > 180) {
    return { valid: false, reason: 'La longitude doit être comprise entre -180° et +180°.' };
  }
  if (lat === 0 && lng === 0) {
    return { valid: false, reason: 'Coordonnées nulles (0, 0) non valides pour un hôtel.' };
  }
  return { valid: true };
}

export async function geocodeHotelAddress(
  address: string,
  city?: string,
  country: string = 'France'
): Promise<GeocodingResult> {
  const fullQuery = [address.trim(), city?.trim(), country?.trim()]
    .filter((v): v is string => Boolean(v))
    .filter((part, idx, arr) => {
      if (idx === 0) return true;
      return !arr[0].toLowerCase().includes(part.toLowerCase());
    })
    .join(', ');

  if (!fullQuery) {
    throw new Error('Veuillez saisir une adresse ou une ville à géocoder.');
  }

  // 1. Google Maps Geocoder (when Maps JS SDK is loaded)
  const g = (window as any).google;
  if (g?.maps?.Geocoder) {
    try {
      const geocoder = new g.maps.Geocoder();
      const response = await geocoder.geocode({ address: fullQuery, region: 'FR' });
      const first = response?.results?.[0];
      if (first?.geometry?.location) {
        const lat = Number(first.geometry.location.lat().toFixed(6));
        const lng = Number(first.geometry.location.lng().toFixed(6));
        const localityComp = first.address_components?.find((c: any) =>
          Array.isArray(c.types) && c.types.includes('locality')
        );
        const countryComp = first.address_components?.find((c: any) =>
          Array.isArray(c.types) && c.types.includes('country')
        );
        return {
          lat,
          lng,
          formattedAddress: first.formatted_address || fullQuery,
          city: localityComp?.long_name || city,
          country: countryComp?.long_name || country,
          locationType: first.geometry.location_type,
          provider: 'google_maps_geocoder',
        };
      }
    } catch (err) {
      console.warn('[GoogleGeocoder] Erreur, bascule Nominatim:', err);
    }
  }

  // 2. Fallback OpenStreetMap Nominatim (if Maps Geocoder library unavailable)
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&addressdetails=1&q=${encodeURIComponent(
    fullQuery
  )}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Échec du géocodage HTTP ${res.status}.`);
  }
  const rows = (await res.json()) as any[];
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`Aucun résultat géographique trouvé pour "${fullQuery}".`);
  }
  const hit = rows[0];
  return {
    lat: Number(Number(hit.lat).toFixed(6)),
    lng: Number(Number(hit.lon).toFixed(6)),
    formattedAddress: String(hit.display_name || fullQuery),
    city: hit.address?.city || hit.address?.town || hit.address?.village || city,
    country: hit.address?.country || country,
    provider: 'nominatim_fallback',
  };
}

export async function reverseGeocodeCoordinates(
  lat: number,
  lng: number
): Promise<{ formattedAddress: string; city?: string; country?: string } | null> {
  const check = validateCoordinates(lat, lng);
  if (!check.valid) return null;

  const g = (window as any).google;
  if (g?.maps?.Geocoder) {
    try {
      const geocoder = new g.maps.Geocoder();
      const response = await geocoder.geocode({ location: { lat, lng } });
      const first = response?.results?.[0];
      if (first) {
        const localityComp = first.address_components?.find((c: any) =>
          Array.isArray(c.types) && c.types.includes('locality')
        );
        const countryComp = first.address_components?.find((c: any) =>
          Array.isArray(c.types) && c.types.includes('country')
        );
        return {
          formattedAddress: first.formatted_address,
          city: localityComp?.long_name,
          country: countryComp?.long_name,
        };
      }
    } catch {
      // fallback below
    }
  }

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      formattedAddress: data.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
      city: data.address?.city || data.address?.town || data.address?.village,
      country: data.address?.country,
    };
  } catch {
    return null;
  }
}
