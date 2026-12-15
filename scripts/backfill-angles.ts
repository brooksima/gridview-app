// One-off backfill of photos.gimbal_yaw / angle_slot for photos uploaded before upload-time angle tagging (Dec 15 2026).
// Input JSON: { photos: Photo[] (all rows), yaw: {photo_id: GimbalYawDegree} from the Dec 15 photo-cleanup analysis,
//               manual: {photo_id: '0'|'180'} picked by visual review for the demo inventory poles (no direction data) }
// Output JSON: [{ id, gimbal_yaw, angle_slot }] using the SAME pole grouping and slot rules as the app (lib/poles, lib/angles).
// Build + run: npx esbuild scripts/backfill-angles.ts --bundle --platform=node --outfile=/tmp/bf.cjs && node /tmp/bf.cjs in.json out.json
import { readFileSync, writeFileSync } from 'node:fs';
import { groupPoles } from '../src/lib/poles';
import { autoSlots, type Slot } from '../src/lib/angles';
import type { Photo } from '../src/lib/types';

const [, , inp, outp] = process.argv;
const { photos, yaw, manual } = JSON.parse(readFileSync(inp, 'utf8')) as { photos: Photo[]; yaw: Record<string, number>; manual: Record<string, Slot> };
for (const p of photos) if (yaw[p.id] != null) p.gimbal_yaw = yaw[p.id];
const out: { id: string; gimbal_yaw: number | null; angle_slot: Slot | null }[] = [];
const seen = new Set<string>();
const t = (p: Photo) => new Date(p.taken_at ?? p.created_at).getTime();
const emit = (ps: Photo[]) => {
  const s = autoSlots(ps.map((p) => ({ yaw: p.gimbal_yaw ?? null, pitch: p.gimbal_pitch, thermal: p.is_thermal, time: t(p) })));
  ps.forEach((p, i) => { seen.add(p.id); out.push({ id: p.id, gimbal_yaw: p.gimbal_yaw ?? null, angle_slot: manual[p.id] ?? s[i] }); });
};
for (const pole of groupPoles(photos)) emit(pole.photos);
for (const p of photos) if (!seen.has(p.id)) emit([p]); // photos without GPS: only nadir/thermal can be told
writeFileSync(outp, JSON.stringify(out));
const c: Record<string, number> = {}; out.forEach((o) => { const k = String(o.angle_slot); c[k] = (c[k] ?? 0) + 1; });
console.log(out.length, c);
