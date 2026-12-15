-- Photo direction + angle slot, for the per-pole angle checklist and the 0°/180°-only Pole inventory.
--
-- gimbal_yaw:   DJI XMP GimbalYawDegree (compass heading the camera faced, -180..180; 0 = north). Falls back to
--               EXIF GPSImgDirection for phone photos. Null when the photo carries no direction.
-- flight_yaw:   DJI XMP FlightYawDegree (heading of the aircraft body). Kept for reference / re-computation.
-- angle_slot:   which required shot this photo fills at its pole:
--                 '0','90','180','270' = side shots, RELATIVE TO THE POLE (not compass): the pole's 0° is the camera
--                                        heading of its first side shot (or of a photo already tagged 0° at that pole);
--                                        the others are that heading +90/+180/+270 (nearest, ±45°).
--                 'nadir'              = straight-down shot (gimbal pitch <= -75°)
--                 'thermal'            = infrared camera shot
--               Null = unknown (no direction data and nobody has set it).
-- angle_source: 'auto' (computed from drone data on upload), 'manual' (set by a person), 'backfill' (set for
--               photos uploaded before this feature, from the Dec 15 2026 photo analysis or a visual review).
-- No RLS changes: the existing photos_update policy (owner any photo, pilot own photos) and the guard trigger
-- already decide who may change these; customers and anon can only read rows they could already read.
alter table public.photos
  add column if not exists gimbal_yaw real check (gimbal_yaw between -360 and 360),
  add column if not exists flight_yaw real check (flight_yaw between -360 and 360),
  add column if not exists angle_slot text check (angle_slot in ('0', '90', '180', '270', 'nadir', 'thermal')),
  add column if not exists angle_source text check (angle_source in ('auto', 'manual', 'backfill'));

comment on column public.photos.gimbal_yaw is 'Camera compass heading (DJI GimbalYawDegree / EXIF GPSImgDirection), degrees';
comment on column public.photos.flight_yaw is 'Aircraft heading (DJI FlightYawDegree), degrees';
comment on column public.photos.angle_slot is 'Required-shot slot at the pole: 0/90/180/270 (relative to the pole''s first side shot), nadir, thermal';
comment on column public.photos.angle_source is 'auto | manual | backfill';
