// Which required shot each photo fills at its pole: 0°, 90°, 180°, 270° (side shots), Nadir (straight down), Thermal.
//
// How the pole's 0° is defined
//   Side angles are RELATIVE TO THE POLE, not compass directions. The app doesn't know which way the power line runs,
//   so the pole's 0° is the camera heading (DJI GimbalYawDegree) of the FIRST visual side shot taken at that pole
//   (earliest capture time). If the pole already has a photo tagged 0° with a known heading (e.g. from an earlier
//   upload batch), that photo's heading is used instead, so later batches line up with earlier ones.
//   Every other side shot gets the nearest of 0/90/180/270 from (its heading − the pole's 0°), i.e. ±45°.
//   Pilots/owner can override any photo's slot by hand in the pole panel ("Set angle").
//   Thermal (infrared) photos always fill the Thermal slot; visual photos with gimbal pitch ≤ −75° fill Nadir.
import type { Photo } from './types';
import { NADIR_PITCH } from './poles';

export type Slot = '0' | '90' | '180' | '270' | 'nadir' | 'thermal';
export const SLOTS: Slot[] = ['0', '90', '180', '270', 'nadir', 'thermal'];
export const SLOT_LABEL: Record<Slot, string> = { 0: '0°', 90: '90°', 180: '180°', 270: '270°', nadir: 'Nadir', thermal: 'Thermal' };
/** The only photos that can carry the Pole inventory (RUS units, wire, splices). Keep in sync with the inventory-ai edge function. */
export const INVENTORY_SLOTS: ReadonlySet<Slot> = new Set<Slot>(['0', '180']);

export interface AngleInput { yaw: number | null; pitch: number | null; thermal: boolean; time: number }
const norm360 = (d: number) => ((d % 360) + 360) % 360;
const kind = (a: AngleInput): 'thermal' | 'nadir' | 'side' => (a.thermal ? 'thermal' : a.pitch != null && a.pitch <= NADIR_PITCH ? 'nadir' : 'side');

export function sideSlot(yaw: number, ref: number): Slot {
  return (['0', '90', '180', '270'] as Slot[])[Math.round(norm360(yaw - ref) / 90) % 4];
}

/** The pole's 0° heading: an existing 0° photo's heading if given, else the first visual side shot with a heading. */
export function referenceYaw(items: AngleInput[], existingRef: number | null = null): number | null {
  if (existingRef != null) return existingRef;
  const sides = items.filter((i) => kind(i) === 'side' && i.yaw != null).sort((a, b) => a.time - b.time);
  return sides[0]?.yaw ?? null;
}

/** Automatic slots for photos of ONE pole (same order as the input). Null = can't tell (side shot without a heading). */
export function autoSlots(items: AngleInput[], existingRef: number | null = null): (Slot | null)[] {
  const ref = referenceYaw(items, existingRef);
  return items.map((i) => {
    const k = kind(i);
    if (k !== 'side') return k;
    return i.yaw != null && ref != null ? sideSlot(i.yaw, ref) : null;
  });
}

/** A photo's slot: what's stored (auto / manual / backfill), else what its pitch/thermal flag alone tells us. */
export function slotOf(p: Pick<Photo, 'angle_slot' | 'is_thermal' | 'gimbal_pitch'>): Slot | null {
  if (p.angle_slot) return p.angle_slot as Slot;
  if (p.is_thermal) return 'thermal';
  if (p.gimbal_pitch != null && p.gimbal_pitch <= NADIR_PITCH) return 'nadir';
  return null;
}

export interface Checklist { have: Record<Slot, number>; missing: Slot[]; unknown: number; complete: boolean; done: number }
export function checklist(slots: (Slot | null)[]): Checklist {
  const have = { 0: 0, 90: 0, 180: 0, 270: 0, nadir: 0, thermal: 0 } as Record<Slot, number>;
  let unknown = 0;
  for (const s of slots) { if (s) have[s]++; else unknown++; }
  const missing = SLOTS.filter((s) => !have[s]);
  return { have, missing, unknown, complete: missing.length === 0, done: SLOTS.length - missing.length };
}
export const poleChecklist = (photos: Photo[]) => checklist(photos.map(slotOf));
export const missingText = (c: Checklist) => c.missing.map((s) => SLOT_LABEL[s]).join(', ');
