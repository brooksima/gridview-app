// RUS 1728F-804 material tables (item letter + name as the drawing lists it), per unit family.
// Read from the April 2005 drawings (A1.1, B1.11, B2.21, B5.21, B6.21, C1.11, C1.11P …). Used to tell the AI which
// letters it may use for a unit, and to drop any point whose letter is not on that unit's table.
export type Part = { letter: string | null; name: string };
const P = (letter: string | null, name: string): Part => ({ letter, name });
const PIN = P('a', 'Insulator, pin type'), POST = P('ea', 'Insulator, post type'), PTB = P('eb', 'Bracket, pole top'),
  POLETOP = P('b', 'Pin, pole top, 20"'), BOLT = P('c-d-ek', 'Bolt, machine 5/8" + square washer + locknut'), NUT = P('d-ek', 'Washer, square + locknut (bolt end)'),
  ARMPIN = P('f', 'Pin, crossarm, steel'), ARM = P('g', 'Crossarm, 8\'-0"'), CARR = P('i-ek', 'Bolt, carriage 3/8" + locknut (brace to arm)'),
  LAG = P('j', 'Screw, lag 1/2" x 4" (braces to pole)'), SUSP = P('k', 'Insulator, suspension (deadend)'), DAB = P('n-d-ek', 'Bolt, double arming + washer + locknut'),
  EYE = P('aa-ek', 'Nut, eye 5/8" + locknut'), UPSET = P('bs', 'Bolt, single upset (neutral)'), SPOOL = P('cm', 'Insulator, spool 3" (neutral)'),
  BRACE = P('cu', 'Brace, 28"'), INSB = P('da', 'Bracket, insulated (neutral)'), OFFN = P('ec', 'Bracket, offset neutral');
const plain = (...n: string[]) => n.map((x) => P(null, x));

/** The parts that may be labeled on one unit, with letters only for RUS 1728F-804 primary framing units. */
export function partsFor(code: string): Part[] {
  const c = code.toUpperCase();
  const post = /P$/.test(c);
  const m = /^([ABC])(\d)\.(\d+)/.exec(c);
  if (m) {
    const n = m[2];
    if (m[1] === 'A' && n === '1' && !/^A1\.1\d/.test(c)) return post ? [POST, PTB, BOLT, NUT, UPSET, SPOOL] : [PIN, POLETOP, BOLT, NUT, UPSET, SPOOL, OFFN];
    if (n === '1') return post ? [POST, PTB, ARM, BRACE, BOLT, NUT, CARR, LAG, UPSET, SPOOL, OFFN] : [PIN, ARMPIN, POLETOP, ARM, BRACE, BOLT, NUT, CARR, LAG, UPSET, SPOOL, OFFN];
    if (n === '2' || n === '3' || n === '4') return post ? [POST, ARM, BRACE, DAB, BOLT, NUT, CARR, LAG, INSB] : [PIN, ARMPIN, ARM, BRACE, DAB, BOLT, NUT, CARR, LAG, INSB];
    return [SUSP, ARM, BRACE, DAB, EYE, NUT, CARR, LAG];
  }
  if (/^E/.test(c)) return plain('guy attachment', 'down guy wire', 'guy guard', 'guy strain insulator');
  if (/^F/.test(c)) return plain('anchor rod', 'anchor');
  if (/^G/.test(c)) return plain('transformer tank', 'transformer bracket', 'primary bushing', 'secondary bushing', 'fused cutout', 'lightning arrester', 'primary lead');
  if (/^H/.test(c)) return plain('ground wire', 'ground rod');
  if (/^J/.test(c)) return plain('secondary rack', 'spool insulator (secondary)', 'clevis');
  if (/^K/.test(c)) return plain('service attachment', 'service drop');
  if (/^[MPS]/.test(c)) return plain('fused cutout', 'lightning arrester', 'switch', 'mounting bracket');
  if (/^N/.test(c)) return [SPOOL, UPSET, ...plain('neutral clevis', 'secondary rack')];
  return [];
}

/** Map an AI letter to this unit's table ("c" -> "c-d-ek"); null when the unit has no such letter. */
export function fitLetter(code: string, letter: unknown): { ok: boolean; letter: string | null; name: string | null } {
  const table = partsFor(code);
  const hasLetters = table.some((p) => p.letter);
  const l = typeof letter === 'string' ? letter.trim().toLowerCase() : '';
  if (!l || l === 'none' || l === 'null' || l === '-') return { ok: true, letter: null, name: null };
  if (!hasLetters) return { ok: false, letter: null, name: null };
  const exact = table.find((p) => p.letter === l) ?? table.find((p) => p.letter && p.letter.split('-')[0] === l.split('-')[0]);
  return exact ? { ok: true, letter: exact.letter, name: exact.name } : { ok: false, letter: null, name: null };
}
export const tableText = (code: string) => partsFor(code).map((p) => (p.letter ? p.letter + ' = ' : '(no letter) ') + p.name).join('; ');
