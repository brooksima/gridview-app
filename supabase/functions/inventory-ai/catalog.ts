// RUS unit code list for the AI prompt, kept small to save tokens.
// public.rus_units holds every unit from USDA RUS Bulletins 1728F-803/-804/-806/-810/-811 and REA 50-4.
// The AI only sees installable units (ai_candidate: no guide drawings, no fill-in-the-blank families, no transmission)
// for the utility's overhead standard plus the underground riser/padmount units, grouped by category,
// with codes that share a description collapsed onto one line. Answers are checked against the same list.
// deno-lint-ignore-file no-explicit-any
export const VOLTAGE_BULLETIN: Record<string, string> = {
  '12.47/7.2 kV': '1728F-804', '24.9/14.4 kV': '1728F-803', '34.5/19.9 kV': 'REA 50-4',
};
const LABEL: Record<string, string> = {
  '1728F-804': 'USDA RUS Bulletin 1728F-804 (12.47/7.2 kV overhead)',
  '1728F-803': 'USDA RUS Bulletin 1728F-803 (24.9/14.4 kV overhead; voltage-specific units carry a "V" prefix, e.g. VC1.11)',
  'REA 50-4': 'REA Bulletin 50-4 (34.5/19.9 kV overhead; "Z" prefix units)',
};
const ABBR: [RegExp, string][] = [
  [/single[- ]phase/g, '1ph'], [/two[- ]phase/g, '2ph'], [/three[- ]phase/g, '3ph'], [/crossarms?/g, 'xarm'],
  [/insulators?/g, 'ins'], [/conductors?/g, 'cond'], [/construction/g, 'constr'], [/assembl(y|ies)/g, 'assy'],
  [/transformers?/g, 'xfmr'], [/padmounted/g, 'padmount'], [/\s+/g, ' '],
];
const short = (d: string) => ABBR.reduce((s, [re, to]) => s.replace(re, to), d.toLowerCase()).replace(/\s*-\s*/g, ' - ').trim();

export type Catalog = { text: string; codes: Set<string>; bulletin: string; label: string };
export async function catalogFor(sql: any, voltage?: string | null): Promise<Catalog> {
  const bulletin = VOLTAGE_BULLETIN[voltage ?? ''] ?? '1728F-804';
  const rows: { code: string; description: string; category: string; bulletin: string }[] = await sql`
    select code, description, category, bulletin from public.rus_units
    where ai_candidate and bulletin in (${bulletin}, '1728F-806') order by sort_key`;
  const cats = new Map<string, Map<string, string[]>>();
  for (const r of rows) {
    const m = cats.get(r.category) ?? cats.set(r.category, new Map()).get(r.category)!;
    const d = short(r.description);
    (m.get(d) ?? m.set(d, []).get(d)!).push(r.code);
  }
  const out: string[] = [];
  for (const [c, m] of cats) { out.push('## ' + c); for (const [d, codes] of m) out.push(codes.join(',') + ': ' + d); }
  return { text: out.join('\n'), codes: new Set(rows.map((r) => r.code)), bulletin, label: LABEL[bulletin] + ' and RUS Bulletin 1728F-806 (underground risers/padmount)' };
}

/** Map an AI answer to a valid code for this utility's list (adds/strips the V or Z prefix when that is the only difference). */
export function normalizeCode(raw: unknown, cat: Catalog): string | null {
  const c = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!c) return null;
  if (cat.codes.has(c)) return c;
  if (cat.bulletin === '1728F-803' && cat.codes.has('V' + c)) return 'V' + c;
  if (cat.bulletin === 'REA 50-4' && cat.codes.has('Z' + c)) return 'Z' + c;
  if (/^[VZ]/.test(c) && cat.codes.has(c.slice(1))) return c.slice(1);
  return null;
}
