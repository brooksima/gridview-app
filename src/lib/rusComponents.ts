/** Component names and RUS 1728F-804 drawing item letters, taken from the April 2005 construction drawings
 *  (e.g. C1.11: a pin insulator, b pole-top pin, f crossarm pin, g crossarm, cu brace, cm spool insulator …).
 *  Used to label each visible part on a 0°/180° photo the way the drawings do. */
export interface Part { letter: string | null; name: string }

const P = (letter: string | null, name: string): Part => ({ letter, name });
const PIN = P('a', 'pin insulator'), POST = P('ea', 'post insulator'), POLETOP = P('b', 'pole-top pin'), PTBRK = P('eb', 'pole-top bracket'),
  ARMPIN = P('f', 'crossarm pin'), ARM = P('g', 'crossarm'), BRACE = P('cu', 'crossarm brace'), SPOOL = P('cm', 'spool insulator (neutral)'),
  BOLT = P('c-d-ek', 'machine bolt, washer & locknut'), DAB = P('n-d-ek', 'double arming bolt'), CARR = P('i-ek', 'carriage bolt'), LAG = P('j', 'lag screw'),
  SUSP = P('k', 'suspension (deadend) insulator'), EYE = P('aa-ek', 'eye nut'), UPSET = P('bs', 'upset bolt (neutral)'), INSBRK = P('da', 'insulated bracket (neutral)'),
  OFFN = P('ec', 'offset neutral bracket');

const TANGENT_ARM = [PIN, ARMPIN, ARM, BRACE, SPOOL, POLETOP, BOLT, CARR, LAG, UPSET, OFFN];
const DOUBLE_ARM = [PIN, ARMPIN, ARM, BRACE, DAB, INSBRK, CARR, LAG, BOLT];
const DEADEND = [SUSP, ARM, BRACE, DAB, EYE, CARR, LAG];

/** Parts that can be labeled for one RUS unit code (most common first). */
export function partsFor(code: string, kind: 'rus_unit' | 'wire' | 'splice' = 'rus_unit'): Part[] {
  if (kind === 'wire') return ['primary conductor', 'neutral conductor', 'secondary triplex', 'service drop', 'guy wire'].map((n) => P(null, n));
  if (kind === 'splice') return ['automatic splice sleeve', 'compression splice'].map((n) => P(null, n));
  const c = code.toUpperCase();
  const post = /P$/.test(c);
  const m = /^([ABC])(\d)\.(\d)/.exec(c);
  if (m) {
    const [, , n] = m;
    if (n === '1' && /^A1\.1/.test(c) && !/^A1\.1\d/.test(c)) return post ? [POST, PTBRK, SPOOL, BOLT, UPSET] : [PIN, POLETOP, SPOOL, BOLT, UPSET, OFFN];
    if (n === '1') return post ? [POST, PTBRK, ARM, BRACE, SPOOL, BOLT, CARR, LAG, UPSET, OFFN] : TANGENT_ARM;
    if (n === '2' || n === '3' || n === '4') return post ? [POST, ARM, BRACE, DAB, INSBRK, CARR, LAG] : DOUBLE_ARM;
    if (n === '5' || n === '6' || n === '7' || n === '8' || n === '9') return DEADEND;
  }
  if (/^E/.test(c)) return ['guy attachment', 'down guy wire', 'guy guard', 'guy strain insulator'].map((n) => P(null, n));
  if (/^F/.test(c)) return ['anchor rod', 'anchor'].map((n) => P(null, n));
  if (/^G/.test(c)) return ['transformer tank', 'fused cutout', 'lightning arrester', 'transformer bracket', 'primary lead', 'secondary bushing'].map((n) => P(null, n));
  if (/^H/.test(c)) return ['ground wire', 'ground rod'].map((n) => P(null, n));
  if (/^J/.test(c)) return ['secondary rack', 'spool insulator', 'clevis'].map((n) => P(null, n));
  if (/^K/.test(c)) return ['service attachment', 'service drop'].map((n) => P(null, n));
  if (/^[MPS]/.test(c)) return ['fused cutout', 'lightning arrester', 'switch', 'mounting bracket'].map((n) => P(null, n));
  if (/^N/.test(c)) return [SPOOL, UPSET, P(null, 'neutral clevis'), P(null, 'secondary rack')];
  return [];
}

/** Material names exactly as the RUS 1728F-804 drawing tables list them, keyed by item letter
 *  (combined leaders like "c-d-ek" name the bolt stack). */
export const MATERIAL: Record<string, string> = {
  a: 'Insulator, pin type', ea: 'Insulator, post type', eb: 'Bracket, pole top', b: 'Pin, pole top, 20"',
  c: 'Bolt, machine, 5/8"', 'c-d-ek': 'Bolt, machine 5/8" + washer + locknut', 'c-d': 'Bolt, machine 5/8" + washer', d: 'Washer, square', f: 'Pin, crossarm, steel',
  'a-f': 'Insulator, pin type + crossarm pin', g: 'Crossarm, 8\'-0"', i: 'Bolt, carriage, 3/8"', 'i-ek': 'Bolt, carriage + locknut', j: 'Screw, lag, 1/2" x 4"',
  k: 'Insulator, suspension', n: 'Bolt, double arming, 5/8"', 'n-d-ek': 'Bolt, double arming + washer + locknut', aa: 'Nut, eye, 5/8"', 'aa-ek': 'Nut, eye + locknut',
  bs: 'Bolt, single upset', cm: 'Insulator, spool, 3"', cu: 'Brace, 28"', da: 'Bracket, insulated', ec: 'Bracket, offset neutral', ek: 'Locknut',
  'd-ek': 'Washer, square + locknut', 'bs-cm': 'Bolt, single upset + spool insulator',
};
