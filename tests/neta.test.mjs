// Unit check for the live NETA thermal ΔT helper. Run: node tests/neta.test.mjs
import assert from 'node:assert/strict';
import { classifyDeltaC, similarKey, thermalDelta, thermalDeltaText } from '../src/lib/neta.ts';

// ANSI/NETA MTS Table 100.18 boundaries (similar components), in °C
assert.equal(classifyDeltaC(0), 'none');
assert.equal(classifyDeltaC(0.99), 'none');
assert.equal(classifyDeltaC(1), 'low');
assert.equal(classifyDeltaC(3), 'low');
assert.equal(classifyDeltaC(3.8), 'low');
assert.equal(classifyDeltaC(3.99), 'low');
assert.equal(classifyDeltaC(4), 'medium');
assert.equal(classifyDeltaC(15), 'medium');
assert.equal(classifyDeltaC(15.01), 'high');

// similar-component names
assert.equal(similarKey('Insulator (lower)'), 'insulator');
assert.equal(similarKey('Insulator (pole top)'), 'insulator');
assert.equal(similarKey('insulator'), 'insulator');
assert.notEqual(similarKey('Neutral insulator'), similarKey('Insulator'));
assert.notEqual(similarKey('Transformer tank'), similarKey('Neutral insulator'));

// real demo photo DJI_..._0014_T: insulators 71.1, 43, 61.5 → ΔT 28.1 °F = 15.6 °C → P1
let d = thermalDelta([{ component: 'Insulator', temp_f: 71.1 }, { component: 'Insulator', temp_f: 43 }, { component: 'Insulator', temp_f: 61.5 }]);
assert.equal(d.worst.deltaF, 28.1);
assert.equal(d.worst.severity, 'high');
assert.equal(thermalDeltaText(d), 'NETA Thermal ΔT: 28.1 °F (15.6 °C) · Insulators → P1 Major');

// real demo photo DJI_..._0002_T: insulators 65.3 / 63 (ΔT 2.3 °F = 1.3 °C → P3); tank, arrester, neutral are not compared
d = thermalDelta([{ component: 'Insulator', temp_f: 65.3 }, { component: 'Insulator', temp_f: 63 }, { component: 'Arrester', temp_f: 43.1 },
  { component: 'Transformer tank', temp_f: 60.2 }, { component: 'Neutral insulator', temp_f: 42.7 }]);
assert.equal(d.groups.length, 1);
assert.equal(d.worst.label, 'Insulators');
assert.equal(d.worst.severity, 'low');

// unlike parts only → no pair
d = thermalDelta([{ component: 'Insulator', temp_f: 51.7 }, { component: 'Cutout', temp_f: 58.8 }, { component: 'Arrester', temp_f: 50.3 }, { component: 'Transformer tank', temp_f: 60.2 }]);
assert.equal(d.worst, null);
assert.equal(thermalDeltaText(d), 'Hottest tag 60.2 °F · No similar-component pair tagged for ΔT');

// lower / pole-top insulators count as similar
d = thermalDelta([{ component: 'Insulator (lower)', temp_f: 51.6 }, { component: 'Insulator (pole top)', temp_f: 50.4 }]);
assert.equal(d.worst.severity, 'none');

// P2 band and string temps from the DB
d = thermalDelta([{ component: 'Cutout', temp_f: '60' }, { component: 'Cutout', temp_f: '50' }]);
assert.equal(d.worst.severity, 'medium'); // 10 °F = 5.6 °C

// no tags at all
d = thermalDelta([{ component: 'Insulator' }]);
assert.equal(d.tagged, 0);
assert.equal(d.maxF, null);
console.log('neta.test.mjs: all checks passed');
