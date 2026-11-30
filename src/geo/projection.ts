import type { Vec2 } from '../model/polygon';

export interface LatLon { lat: number; lon: number }

/**
 * Local tangent-plane projection around an origin. Accurate to well under a
 * centimeter over the few hundred meters a building spans.
 */
export class LocalProjection {
  private readonly mPerDegLat: number;
  private readonly mPerDegLon: number;

  constructor(readonly origin: LatLon) {
    const phi = (origin.lat * Math.PI) / 180;
    // WGS84 meridional / parallel degree lengths.
    this.mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
    this.mPerDegLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  }

  toLocal(p: LatLon): Vec2 {
    return [(p.lon - this.origin.lon) * this.mPerDegLon, (p.lat - this.origin.lat) * this.mPerDegLat];
  }

  toLatLon([x, y]: Vec2): LatLon {
    return { lat: this.origin.lat + y / this.mPerDegLat, lon: this.origin.lon + x / this.mPerDegLon };
  }
}
