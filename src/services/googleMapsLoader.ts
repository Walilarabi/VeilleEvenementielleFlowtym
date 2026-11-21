/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export function getGoogleMapsApiKey(): string {
  const envKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (
    envKey &&
    typeof envKey === 'string' &&
    envKey.trim().length > 0 &&
    !envKey.includes('MY_GOOGLE_MAPS_API_KEY')
  ) {
    return envKey.trim();
  }
  return '';
}

export function hasGoogleMapsApiKey(): boolean {
  return getGoogleMapsApiKey().length > 0;
}
