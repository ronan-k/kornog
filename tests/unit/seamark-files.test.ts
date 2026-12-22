// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { cellFiles, markOf } from '../../scripts/seamarks-format.mjs';
import { readMarks } from '../../src/layers/marks/marks';

const at = (tags: Record<string, string>, lat = 48.2676346, lon = -4.657042) => ({ type: 'node', id: 1, lat, lon, tags });

describe('one object of OpenStreetMap', () => {
  it('gives a cardinal its quadrant and says it is a buoy', () => {
    expect(markOf(at({ 'seamark:type': 'buoy_cardinal', 'seamark:buoy_cardinal:category': 'north', 'seamark:name': 'Mendufa' }))).toEqual({ kind: 'north', lat: 48.26763, lon: -4.65704, floating: true, name: 'Mendufa', info: '' });
    expect(markOf(at({ 'seamark:type': 'beacon_cardinal', 'seamark:beacon_cardinal:category': 'south' }))).toMatchObject({ kind: 'south', floating: false, name: '' });
    // Without a quadrant nobody can tell the safe side
    expect(markOf(at({ 'seamark:type': 'beacon_cardinal' }))).toBeNull();
  });

  it('takes the centre of an area', () => {
    expect(markOf({ type: 'way', id: 2, center: { lat: 48, lon: -5 }, tags: { 'seamark:type': 'rock', 'seamark:rock:water_level': 'awash' } })).toMatchObject({ kind: 'rock', lat: 48, lon: -5, info: 'awash' });
  });

  it('keeps the wrecks and obstructions a boat can touch, and those nobody qualified', () => {
    const wreck = (more: Record<string, string>) => markOf(at({ 'seamark:type': 'wreck', ...more }));
    expect(wreck({ 'seamark:wreck:category': 'dangerous' })?.kind).toBe('wreck');
    expect(wreck({ 'seamark:wreck:category': 'hull_showing' })?.kind).toBe('wreck');
    expect(wreck({})?.kind).toBe('wreck');
    expect(wreck({ 'seamark:wreck:category': 'non-dangerous' })).toBeNull();
    expect(wreck({ 'seamark:wreck:category': 'non-dangerous', 'seamark:wreck:water_level': 'awash' })?.kind).toBe('wreck');
    expect(wreck({ depth: '35' })).toBeNull();
    expect(markOf(at({ 'seamark:type': 'obstruction', 'seamark:obstruction:category': 'wellhead' }))).toBeNull();
  });

  it('leaves out the marks of rivers and canals', () => {
    expect(markOf(at({ 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': 'port', 'seamark:buoy_lateral:system': 'cevni' }))).toBeNull();
    expect(markOf(at({ 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': 'waterway_left' }))).toBeNull();
    expect(markOf(at({ 'seamark:type': 'buoy_lateral', 'seamark:buoy_lateral:category': 'preferred_channel_port' }))?.kind).toBe('port');
  });

  it('writes the light the way charts do', () => {
    const light = { 'seamark:type': 'light_minor', 'seamark:light:character': 'Fl', 'seamark:light:group': '2', 'seamark:light:colour': 'red', 'seamark:light:period': '6', 'seamark:light:range': '5' };
    expect(markOf(at(light))).toMatchObject({ kind: 'light', info: 'Fl(2)R 6s 5M' });
    // Sectors: every colour once
    expect(markOf(at({ 'seamark:type': 'light_major', 'seamark:light:1:character': 'Oc', 'seamark:light:1:colour': 'white', 'seamark:light:1:period': '4', 'seamark:light:2:colour': 'red' }))?.info).toBe('Oc.WR 4s');
  });
});

describe('the files', () => {
  const north = at({ 'seamark:type': 'buoy_cardinal', 'seamark:buoy_cardinal:category': 'north', 'seamark:name': 'Mendufa' });
  const { files, index } = cellFiles([north, { ...north, id: 2, lat: 47.9, lon: 1.2 }], '2026-12-22', [[43, -6, 51, 3]]);

  it('are cut by degree and listed with the date of the data', () => {
    expect(Object.keys(files).sort()).toEqual(['47_1.json', '48_-5.json']);
    expect(index).toEqual({ date: '2026-12-22', areas: [[43, -6, 51, 3]], cells: ['47_1', '48_-5'] });
  });

  it('are read back as they were', () => {
    expect(readMarks(JSON.parse(files['48_-5.json']))).toEqual([{ kind: 'north', lat: 48.26763, lon: -4.65704, floating: true, name: 'Mendufa', info: '' }]);
  });

  it('give a light to the mark that carries it instead of drawing both', () => {
    const lamp = at({ 'seamark:type': 'light_minor', 'seamark:light:character': 'Q', 'seamark:light:colour': 'white' });
    const read = readMarks(JSON.parse(cellFiles([lamp, { ...north, id: 3 }], '2026-12-22', []).files['48_-5.json']));
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ kind: 'north', info: 'Q' });
  });
});

it('refuses what is not a file of marks', () => {
  expect(() => readMarks({ hello: 1 })).toThrow();
});
