import type { OverpassElement } from './osmBuildings';
import type { LatLon } from './projection';

export interface GeocodeResult extends LatLon {
  displayName: string;
  osmType?: 'node' | 'way' | 'relation';
  osmId?: number;
}

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

/** Accept "lat, lon" typed directly, e.g. "40.7484, -73.9857". */
export function parseLatLon(q: string): LatLon | undefined {
  const m = q.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return undefined;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : undefined;
}

/**
 * Geocode an address with OpenStreetMap Nominatim (free, 1 request/second,
 * no autocomplete — we only call it when the user presses Search).
 */
export async function geocode(query: string, signal?: AbortSignal): Promise<GeocodeResult[]> {
  const ll = parseLatLon(query);
  if (ll) return [{ ...ll, displayName: `${ll.lat.toFixed(6)}, ${ll.lon.toFixed(6)}` }];
  const url = `${NOMINATIM}?format=jsonv2&limit=5&addressdetails=0&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Address lookup failed (${res.status})`);
  const data: { lat: string; lon: string; display_name: string; osm_type?: string; osm_id?: number }[] = await res.json();
  return data.map((d) => ({
    lat: Number(d.lat),
    lon: Number(d.lon),
    displayName: d.display_name,
    osmType: d.osm_type as GeocodeResult['osmType'],
    osmId: d.osm_id,
  }));
}

export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

export function buildingsQuery({ lat, lon }: LatLon, radius: number): string {
  const around = `(around:${radius},${lat.toFixed(7)},${lon.toFixed(7)})`;
  return `[out:json][timeout:25];
(
  way${around}["building"];
  relation${around}["building"]["type"~"multipolygon|building"];
  way${around}["building:part"];
  relation${around}["building:part"]["type"="multipolygon"];
);
out tags geom;`;
}

/** Fetch buildings and building parts around a point, trying several free Overpass mirrors. */
export async function fetchBuildings(center: LatLon, radius = 60, signal?: AbortSignal): Promise<OverpassElement[]> {
  const body = 'data=' + encodeURIComponent(buildingsQuery(center, radius));
  let lastErr: unknown;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    signal?.addEventListener('abort', () => ctrl.abort(), { once: true });
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        body,
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      if (!res.ok) throw new Error(`${new URL(endpoint).host} responded ${res.status}`);
      const json: { elements: OverpassElement[] } = await res.json();
      return json.elements ?? [];
    } catch (e) {
      if (signal?.aborted) throw e;
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`Could not reach the OpenStreetMap building service: ${String((lastErr as Error)?.message ?? lastErr)}`);
}
