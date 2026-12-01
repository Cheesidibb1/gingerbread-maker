import { describe, expect, it } from 'vitest';
import { parseLatLon, buildingsQuery } from '../src/geo/api';
import { assembleRings, groupVolumes, normalizeRoofShape, parseLength, parseOverpass, specFromTags } from '../src/geo/osmBuildings';
import { LocalProjection } from '../src/geo/projection';
import { signedArea, type Vec2 } from '../src/model/polygon';
import fixture from './fixtures/overpass-sample.json';

const origin = { lat: 51.5, lon: -0.12 };
const proj = new LocalProjection(origin);

describe('parseLength', () => {
  it.each([
    ['12', 12], ['12 m', 12], ['12.5m', 12.5], ['40 ft', 12.192], ["40'", 12.192], ['10\'6"', 3.2004], ['7,5', 7.5],
  ])('%s → %f m', (raw, m) => expect(parseLength(raw)).toBeCloseTo(m, 3));
  it('rejects junk', () => expect(parseLength('tall')).toBeUndefined());
});

describe('specFromTags', () => {
  const sq: Vec2[] = [[0, 0], [10, 0], [10, 8], [0, 8]];
  it('uses height and roof:height so the total height matches', () => {
    const s = specFromTags('a', sq, [], { building: 'house', height: '9', 'roof:height': '3', 'roof:shape': 'gabled' });
    expect(s.eaveHeight + s.roofHeight).toBeCloseTo(9);
    expect(s.guessed).toEqual({ height: false, roofShape: false, roofHeight: false });
  });
  it('guesses a gabled roof for houses and flat for others', () => {
    expect(specFromTags('a', sq, [], { building: 'house' }).roofShape).toBe('gabled');
    expect(specFromTags('a', sq, [], { building: 'office' }).roofShape).toBe('flat');
    expect(specFromTags('a', sq, [], { building: 'house' }).guessed.roofShape).toBe(true);
  });
  it('derives height from levels', () => {
    const s = specFromTags('a', sq, [], { building: 'apartments', 'building:levels': '5' });
    expect(s.eaveHeight).toBeCloseTo(15);
    expect(s.guessed.height).toBe(false);
  });
  it('maps exotic roof shapes', () => {
    expect(normalizeRoofShape('gambrel')).toBe('gabled');
    expect(normalizeRoofShape('mansard')).toBe('hipped');
    expect(normalizeRoofShape('dome')).toBe('dome');
    expect(normalizeRoofShape('onion')).toBe('dome');
    expect(normalizeRoofShape('round')).toBe('round');
    expect(normalizeRoofShape('cone')).toBe('cone');
    expect(normalizeRoofShape('weird')).toBeUndefined();
  });
});

describe('assembleRings', () => {
  it('joins split, reversed way segments into one ring', () => {
    const rings = assembleRings([
      [[0, 0], [10, 0], [10, 10]],
      [[0, 0], [0, 10]],
      [[0, 10], [10, 10]].reverse() as Vec2[],
    ]);
    expect(rings).toHaveLength(1);
    expect(Math.abs(signedArea(rings[0]))).toBeCloseTo(100);
  });
});

describe('parseOverpass', () => {
  const groups = parseOverpass(fixture.elements as never, proj);

  it('finds the building under the searched point first', () => {
    expect(groups[0].label).toBe('Test Cottage');
    expect(groups[0].distance).toBe(0);
    expect(groups[0].outline.roofShape).toBe('gabled');
  });

  it('reads multipolygon relations with courtyards', () => {
    const court = groups.find((g) => g.id === 'relation/100')!;
    expect(court.outline.holes).toHaveLength(1);
    expect(court.outline.eaveHeight).toBeCloseTo(12);
  });

  it('uses building:parts instead of the outline when mapped', () => {
    const church = groups.find((g) => g.label === 'St Test')!;
    expect(church.parts).toHaveLength(2);
    expect(groupVolumes(church).map((s) => s.roofShape).sort()).toEqual(['gabled', 'pyramidal']);
  });

  it('ignores the standalone building:part ways as buildings', () => {
    expect(groups.every((g) => !g.id.startsWith('way/30'))).toBe(true);
  });
});

describe('api helpers', () => {
  it('parses lat, lon input', () => {
    expect(parseLatLon('40.7484, -73.9857')).toEqual({ lat: 40.7484, lon: -73.9857 });
    expect(parseLatLon('123 Main St')).toBeUndefined();
  });
  it('builds an Overpass query that asks for geometry', () => {
    const q = buildingsQuery(origin, 50);
    expect(q).toContain('out tags geom');
    expect(q).toContain('around:50,51.5000000,-0.1200000');
  });
});
