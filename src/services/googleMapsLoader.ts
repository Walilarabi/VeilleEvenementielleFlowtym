/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { setOptions, importLibrary } from '@googlemaps/js-api-loader';


let isConfigured = false;
let loadPromise: Promise<typeof google> | null = null;

export function getGoogleMapsApiKey(): string {
  const envKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (envKey && envKey.trim().length > 0 && !envKey.includes('MY_GOOGLE_MAPS_API_KEY')) {
    return envKey.trim();
  }
  return '';
}

export function hasGoogleMapsApiKey(): boolean {
  return getGoogleMapsApiKey().length > 0;
}

export function loadGoogleMaps(): Promise<typeof google> {
  if (loadPromise) {
    return loadPromise;
  }

  loadPromise = (async () => {
    if (!isConfigured) {
      const key = getGoogleMapsApiKey();
      if (!key) {
        throw new Error('Clé Google Maps absente : renseignez VITE_GOOGLE_MAPS_API_KEY (clé restreinte par référent HTTP).');
      }
      setOptions({
        key,
        v: 'weekly',
        language: 'fr',
        region: 'FR',
      });
      isConfigured = true;
    }

    await importLibrary('maps');
    await importLibrary('marker');
    await importLibrary('geometry');

    return (window as any).google;
  })();

  return loadPromise;
}
