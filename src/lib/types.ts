export type Role = 'owner' | 'pilot' | 'customer';
export type Status = 'pending' | 'approved' | 'denied';
export type Severity = 'none' | 'low' | 'medium' | 'high';

export interface Company { id: string; name: string }
export interface Profile {
  id: string; email: string; full_name: string; phone: string | null;
  requested_role: Role; requested_company: string | null;
  role: Role; status: Status; company_id: string | null;
  reviewed_at: string | null; created_at: string;
}
export interface Photo {
  id: string; company_id: string; territory: string | null; circuit: string | null;
  issue: string | null; severity: Severity; storage_path: string; thumb_path: string | null;
  original_name: string | null; lat: number | null; lng: number | null; has_gps: boolean;
  taken_at: string | null; pilot_id: string | null; created_at: string; public_demo?: boolean;
  gimbal_pitch: number | null; is_thermal: boolean;
  /** camera heading (deg), aircraft heading (deg), required-shot slot at the pole (see lib/angles.ts) */
  gimbal_yaw?: number | null; flight_yaw?: number | null;
  angle_slot?: '0' | '90' | '180' | '270' | 'nadir' | 'thermal' | null; angle_source?: 'auto' | 'manual' | 'backfill' | null;
}

/** The sample company shown in the public demo (and to the App Review login). */
export const DEMO_COMPANY_ID = '8b3990cb-168e-48af-b62e-2b481da4ad7f';

export const SIGNUP_COMPANIES = ['DTE Energy', 'Consumers Energy', 'Toledo Edison (FirstEnergy)', 'Hancock-Wood Electric Co-op', 'Other'];

export const SEV_COLOR: Record<Severity, string> = { high: '#ff3b3b', medium: '#ff7a1a', low: '#ffd23f', none: '#4f9fd1' };
/** Display labels: ANSI/NETA MTS Table 100.18 priorities (see lib/neta.ts). Stored keys are unchanged. */
export const SEV_LABEL: Record<Severity, string> = { high: 'NETA P1', medium: 'NETA P2', low: 'NETA P3', none: 'NETA P4' };
export const SEV_RANK: Record<Severity, number> = { none: 0, low: 1, medium: 2, high: 3 };

export const ISSUE_PRESETS: { issue: string; severity: Severity }[] = [
  { issue: 'Broken crossarm', severity: 'high' },
  { issue: 'Cracked insulator', severity: 'medium' },
  { issue: 'Leaning pole', severity: 'medium' },
  { issue: 'Pole top', severity: 'medium' },
  { issue: 'Vegetation contact', severity: 'low' },
  { issue: 'Bird nest', severity: 'low' },
];
