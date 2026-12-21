// Validates the DJI Pilot 2 flight plan export on ONE Darby Rd pole (read-only; touches no photos or tags).
// Run: node --experimental-strip-types scripts/test-dji-kmz.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { buildFlightPlanKmz, planWaypoints } from '../src/lib/djiKmz.ts';

const pole = { lat: 41.9010481638889, lng: -83.54156605, label: 'Darby Rd #10' };
const FT = 0.3048;
const out = '/workspace/gridview-test';
mkdirSync(out, { recursive: true });

const r = buildFlightPlanKmz([pole], { name: 'Darby Rd 10' });
const kmzPath = out + '/sample-darby-pole.kmz';
writeFileSync(kmzPath, r.kmz);

// unzip
const dir = out + '/sample-darby-pole-unzipped';
rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
execFileSync('unzip', ['-o', '-q', kmzPath, '-d', dir]);
const listing = execFileSync('unzip', ['-Z1', kmzPath]).toString().trim().split('\n');
assert.deepEqual(listing.sort(), ['wpmz/template.kml', 'wpmz/waylines.wpml'], 'archive must hold wpmz/template.kml and wpmz/waylines.wpml');
execFileSync('unzip', ['-t', kmzPath]); // CRC check

const tpl = readFileSync(dir + '/wpmz/template.kml', 'utf8');
const wl = readFileSync(dir + '/wpmz/waylines.wpml', 'utf8');
for (const [name, xml] of [['template.kml', tpl], ['waylines.wpml', wl]]) {
  try { execFileSync('python3', ['-c', 'import sys, xml.dom.minidom as m; m.parseString(sys.stdin.buffer.read())'], { input: xml }); } catch { throw new Error(name + ' is not well-formed XML'); }
  assert.ok(xml.includes('xmlns:wpml="http://www.dji.com/wpmz/1.0.2"'), name + ' must declare WPML 1.0.2');
  assert.ok(xml.includes('<wpml:droneEnumValue>99</wpml:droneEnumValue>') && xml.includes('<wpml:droneSubEnumValue>1</wpml:droneSubEnumValue>'), name + ' must be set for the Matrice 4T');
}
assert.ok(tpl.includes('<wpml:templateType>waypoint</wpml:templateType>'));
assert.ok(tpl.includes('<wpml:heightMode>relativeToStartPoint</wpml:heightMode>'));
assert.ok(wl.includes('<wpml:executeHeightMode>relativeToStartPoint</wpml:executeHeightMode>'));

const placemarks = (xml) => xml.split('<Placemark>').slice(1).map((s) => s.split('</Placemark>')[0]);
const tag = (s, t) => { const m = s.match(new RegExp('<' + t + '>([^<]*)</' + t + '>')); return m ? m[1].trim() : null; };
const M = 111320;
const results = [];
for (const [name, xml, hTag] of [['template.kml', tpl, 'wpml:height'], ['waylines.wpml', wl, 'wpml:executeHeight']]) {
  const pm = placemarks(xml);
  const shots = pm.filter((p) => p.includes('takePhoto'));
  assert.equal(shots.length, 5, name + ': expected 5 photo waypoints, got ' + shots.length);
  const expect = [
    { suffix: 'P1_0deg', pitch: -15, hFt: 45, side: 'north' },
    { suffix: 'P1_90deg', pitch: -15, hFt: 45, side: 'east' },
    { suffix: 'P1_180deg', pitch: -15, hFt: 45, side: 'south' },
    { suffix: 'P1_270deg', pitch: -15, hFt: 45, side: 'west' },
    { suffix: 'P1_nadir', pitch: -90, hFt: 60, side: 'over' },
  ];
  shots.forEach((p, i) => {
    const e = expect[i];
    const [lng, lat] = tag(p, 'coordinates').split(',').map(Number);
    const north = (lat - pole.lat) * M, east = (lng - pole.lng) * M * Math.cos(pole.lat * Math.PI / 180);
    const dFt = Math.hypot(north, east) / FT;
    const hFt = Number(tag(p, hTag)) / FT;
    const pitch = Number(tag(p, 'wpml:gimbalPitchRotateAngle'));
    const suffix = tag(p, 'wpml:fileSuffix');
    const heading = tag(p, 'wpml:waypointHeadingAngle');
    const mode = tag(p, 'wpml:waypointHeadingMode');
    assert.equal(suffix, e.suffix, name + ' shot ' + i);
    assert.equal(pitch, e.pitch, name + ' ' + e.suffix + ' gimbal pitch');
    assert.ok(Math.abs(hFt - e.hFt) < 0.1, name + ' ' + e.suffix + ' height ' + hFt);
    let yawToPole = null;
    if (e.side === 'over') {
      assert.ok(dFt < 0.1, name + ' nadir must be centered over the pole');
    } else {
      assert.ok(Math.abs(dFt - 25) < 0.1, name + ' ' + e.suffix + ' standoff ' + dFt);
      const okSide = { north: north > 7 && Math.abs(east) < 0.05, east: east > 7 && Math.abs(north) < 0.05, south: north < -7 && Math.abs(east) < 0.05, west: east < -7 && Math.abs(north) < 0.05 }[e.side];
      assert.ok(okSide, name + ' ' + e.suffix + ' is on the ' + e.side + ' side');
      // yaw must point from the drone back to the pole
      const want = ((Math.atan2(-east, -north) * 180 / Math.PI + 540) % 360) - 180;
      yawToPole = Number(heading);
      assert.equal(mode, 'smoothTransition');
      assert.ok(Math.abs(((yawToPole - want + 540) % 360) - 180) < 0.2, name + ' ' + e.suffix + ' yaw ' + yawToPole + ' should be ' + want.toFixed(1));
    }
    if (name === 'waylines.wpml') results.push({ shot: e.suffix, lat: +lat.toFixed(7), lng: +lng.toFixed(7), distFromPoleFt: +dFt.toFixed(1), heightFt: +hFt.toFixed(1), yawDeg: yawToPole, gimbalPitch: pitch, takePhoto: true });
  });
}

// two-pole check (plan only): transit legs between poles must be at pole height + 25 ft
const two = planWaypoints([pole, { lat: 41.9007109194444, lng: -83.5422821694444 }]);
const transit = two.filter((w) => w.kind === 'transit' || w.kind === 'climb');
assert.ok(transit.length === 2 && transit.every((w) => Math.abs(w.heightM / FT - 70) < 0.01), 'transit height must be 70 ft');
assert.equal(two.filter((w) => w.photo).length, 10);

console.table(results);
console.log('OK: ' + kmzPath + ' — ' + listing.join(', ') + '; 5 photo stops verified in both files; transit height 70 ft verified for 2 poles.');
