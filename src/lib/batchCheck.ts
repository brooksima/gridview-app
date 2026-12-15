// Angle check for an upload batch: groups the new photos into poles (same rule as the map), works out each photo's
// slot (0/90/180/270/nadir/thermal, see angles.ts) and which required angles each pole is still missing, counting photos
// already uploaded at that pole when there's signal. Runs on the device before upload, so it also works offline.
import { supabase } from './supabase';
import { groupPoles, POLE_RADIUS_M } from './poles';
import type { Photo } from './types';
import { autoSlots, checklist, slotOf, type Checklist, type Slot } from './angles';

export interface BatchItem { key: string; lat: number | null; lng: number | null; takenAt: Date | null; pitch: number | null; thermal: boolean; yaw: number | null }
export interface BatchPole { first: number; n: number; existing: number; lat: number; lng: number; check: Checklist; unknownNew: number }
export interface BatchResult { slots: Record<string, Slot | null>; poles: BatchPole[]; checkedExisting: boolean; noGps: number }

const M_LAT = 111320;
const dist = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) =>
  Math.hypot((a.lng - b.lng) * M_LAT * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * M_LAT);
const t = (d: Date | null) => d?.getTime() ?? 0;

type Existing = Pick<Photo, 'id' | 'lat' | 'lng' | 'gimbal_pitch' | 'is_thermal' | 'gimbal_yaw' | 'angle_slot'>;
async function nearbyExisting(companyId: string, pts: { lat: number; lng: number }[]): Promise<Existing[] | null> {
  if (!pts.length || !navigator.onLine) return null;
  const pad = 0.0004; // ~40 m
  const lat0 = Math.min(...pts.map((p) => p.lat)) - pad, lat1 = Math.max(...pts.map((p) => p.lat)) + pad;
  const lng0 = Math.min(...pts.map((p) => p.lng)) - pad, lng1 = Math.max(...pts.map((p) => p.lng)) + pad;
  const q = supabase.from('photos').select('id, lat, lng, gimbal_pitch, is_thermal, gimbal_yaw, angle_slot')
    .eq('company_id', companyId).gte('lat', lat0).lte('lat', lat1).gte('lng', lng0).lte('lng', lng1).limit(2000);
  const timeout = new Promise<null>((res) => setTimeout(() => res(null), 5000));
  const r = await Promise.race([q.then((x) => x), timeout]).catch(() => null);
  if (!r || r.error) return null;
  return (r.data ?? []) as Existing[];
}

export async function analyzeBatch(companyId: string | null, items: BatchItem[]): Promise<BatchResult> {
  const slots: Record<string, Slot | null> = {};
  const gps = items.filter((i) => i.lat != null && i.lng != null);
  const fake = gps.map((i) => ({
    id: i.key, company_id: companyId ?? 'batch', lat: i.lat, lng: i.lng, has_gps: true, taken_at: i.takenAt?.toISOString() ?? null,
    created_at: new Date(0).toISOString(), gimbal_pitch: i.pitch, is_thermal: i.thermal, severity: 'none',
  })) as unknown as Photo[];
  const byKey = new Map(items.map((i) => [i.key, i]));
  const groups = groupPoles(fake);
  const existing = companyId ? await nearbyExisting(companyId, gps as { lat: number; lng: number }[]) : null;
  const poles: BatchPole[] = groups.map((g) => {
    const mine = g.photos.map((p) => byKey.get(p.id)!);
    const ex = (existing ?? []).filter((e) => e.lat != null && e.lng != null && mine.some((m) => dist(m as { lat: number; lng: number }, e as { lat: number; lng: number }) <= POLE_RADIUS_M));
    const exRef = ex.find((e) => slotOf(e) === '0' && e.gimbal_yaw != null)?.gimbal_yaw ?? null;
    const s = autoSlots(mine.map((m) => ({ yaw: m.yaw, pitch: m.pitch, thermal: m.thermal, time: t(m.takenAt) })), exRef);
    mine.forEach((m, i) => { slots[m.key] = s[i]; });
    return { first: Math.min(...mine.map((m) => t(m.takenAt))), n: mine.length, existing: ex.length, lat: g.lat, lng: g.lng, check: checklist([...ex.map(slotOf), ...s]), unknownNew: s.filter((x) => x == null).length };
  });
  poles.sort((a, b) => a.first - b.first);
  for (const i of items) if (!(i.key in slots)) slots[i.key] = autoSlots([{ yaw: i.yaw, pitch: i.pitch, thermal: i.thermal, time: 0 }])[0];
  return { slots, poles, checkedExisting: existing != null, noGps: items.length - gps.length };
}
