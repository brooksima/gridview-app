import type { Severity } from './types';

/** ANSI/NETA MTS Table 100.18 display labels for the existing severity keys.
 *  The stored keys ('high' | 'medium' | 'low' | 'none') and colours are unchanged; only the words shown change. */
export const NETA_SHORT: Record<Severity, string> = { high: 'P1 Major', medium: 'P2 Probable', low: 'P3 Possible', none: 'P4 Baseline' };
export const NETA_PICK: Record<Severity, string> = { high: 'NETA P1 · Major', medium: 'NETA P2 · Probable', low: 'NETA P3 · Possible', none: 'NETA P4 · Baseline' };
export const NETA_WORD: Record<Severity, string> = { high: 'Major', medium: 'Probable', low: 'Possible', none: 'Baseline' };
export const NETA_DESC: Record<Severity, string> = {
  high: 'NETA P1 — Major Deficiency (ΔT > 27 °F / 15 °C similar or > 72 °F / 40 °C above ambient; repair immediately)',
  medium: 'NETA P2 — Probable Deficiency (ΔT 7–27 °F / 4–15 °C similar or 20–72 °F / 11–40 °C above ambient; repair as time permits)',
  low: 'NETA P3 — Possible Deficiency (ΔT 2–5 °F / 1–3 °C similar or 2–18 °F / 1–10 °C above ambient; warrants investigation)',
  none: 'NETA P4 — Normal / Baseline (ΔT < 2 °F / 1 °C; routine monitoring)',
};
/** Display order, most serious first. */
export const NETA_ORDER: Severity[] = ['high', 'medium', 'low', 'none'];

const KEY_FOR: Record<string, Severity> = { p1: 'high', p2: 'medium', p3: 'low', p4: 'none' };
export const netaSeverityFor = (p: 'p1' | 'p2' | 'p3' | 'p4'): Severity => KEY_FOR[p];

/** Classify a similar-component ΔT in °C per ANSI/NETA MTS Table 100.18.
 *  < 1 °C → P4 · ≥ 1 and < 4 °C → P3 · ≥ 4 and ≤ 15 °C → P2 · > 15 °C → P1. */
export function classifyDeltaC(dtC: number): Severity {
  if (!(dtC >= 1)) return 'none';
  if (dtC < 4) return 'low';
  if (dtC <= 15) return 'medium';
  return 'high';
}

export interface TempTag { component?: string | null; temp_f?: number | null }

/** Group name for "similar components": lower-case, drop parenthetical notes such as "(lower)" or "(pole top)",
 *  drop trailing numbers, collapse spaces. "Neutral insulator" stays separate from "Insulator". */
export function similarKey(name: string | null | undefined): string {
  const s = (name ?? '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/#?\d+\b/g, ' ').replace(/[^a-z\s/-]/g, ' ').replace(/\s+/g, ' ').trim();
  return s || 'component';
}
const plural = (s: string) => {
  const t = s.charAt(0).toUpperCase() + s.slice(1);
  if (/s$/.test(t)) return t;
  if (/[^aeiou]y$/.test(t)) return t.slice(0, -1) + 'ies';
  return t + 's';
};

export interface SimilarGroup { key: string; label: string; count: number; minF: number; maxF: number; deltaF: number; deltaC: number; severity: Severity }

export interface ThermalDelta {
  /** number of temperature tags on the photo */
  tagged: number;
  /** hottest tagged temperature, °F */
  maxF: number | null;
  /** groups of similar components with 2+ tagged parts */
  groups: SimilarGroup[];
  /** the group with the largest ΔT, or null when no similar-component pair is tagged */
  worst: SimilarGroup | null;
}

/** Live, read-only ΔT between similar components on one thermal photo. Never writes anything. */
export function thermalDelta(tags: TempTag[]): ThermalDelta {
  const temps = tags.filter((t) => t.temp_f != null && Number.isFinite(Number(t.temp_f)));
  const by = new Map<string, number[]>();
  for (const t of temps) { const k = similarKey(t.component); (by.get(k) ?? by.set(k, []).get(k)!).push(Number(t.temp_f)); }
  const groups: SimilarGroup[] = [];
  for (const [key, v] of by) {
    if (v.length < 2) continue;
    const minF = Math.min(...v), maxF = Math.max(...v);
    const deltaF = Math.round((maxF - minF) * 100) / 100;
    const deltaC = deltaF / 1.8;
    groups.push({ key, label: plural(key), count: v.length, minF, maxF, deltaF, deltaC, severity: classifyDeltaC(deltaC) });
  }
  groups.sort((a, b) => b.deltaF - a.deltaF);
  return { tagged: temps.length, maxF: temps.length ? Math.max(...temps.map((t) => Number(t.temp_f))) : null, groups, worst: groups[0] ?? null };
}

const f1 = (n: number) => n.toFixed(1);

/** One-line readout, e.g. "NETA Thermal ΔT: 6.9 °F (3.8 °C) · Insulators → P3 Possible". */
export function thermalDeltaText(d: ThermalDelta): string {
  if (d.worst) {
    const w = d.worst;
    return 'NETA Thermal ΔT: ' + f1(w.deltaF) + ' °F (' + f1(w.deltaC) + ' °C) · ' + w.label + ' → ' + NETA_SHORT[w.severity];
  }
  return (d.maxF != null ? 'Hottest tag ' + f1(d.maxF) + ' °F · ' : '') + 'No similar-component pair tagged for ΔT';
}
