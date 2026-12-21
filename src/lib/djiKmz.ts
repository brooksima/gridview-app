// DJI Pilot 2 flight plan (.kmz) export for pole inspections on the DJI Matrice 4T.
//
// The file is a DJI WPML 1.0.2 route archive (a ZIP with wpmz/template.kml + wpmz/waylines.wpml),
// the format DJI Pilot 2 imports as a waypoint route.
//
// For every pole (at its GPS position) the drone flies 5 photo stops:
//   0° (North side), 90° (East side), 180° (South side), 270° (West side):
//       standoff distance away from the pole, at the pole-top height, nose pointed at the pole,
//       camera tilted 15° down, one photo (wide + infrared).
//   Nadir (top-down): straight over the pole, 15 ft above the pole top, camera straight down, one photo.
// Between poles the drone climbs to 25 ft above the pole top so it clears the wires.

export interface FlightPole { lat: number; lng: number; label?: string }

export interface FlightPlanOptions {
  /** Pole height in feet (default 45). Side photos are taken at this height. */
  poleHeightFt?: number;
  /** Horizontal distance from the pole for the side photos, in feet (default 25). */
  standoffFt?: number;
  /** Route name shown in DJI Pilot 2. */
  name?: string;
}

export const DEFAULT_POLE_HEIGHT_FT = 45;
export const DEFAULT_STANDOFF_FT = 25;
export const NADIR_ABOVE_TOP_FT = 15;
export const TRANSIT_ABOVE_TOP_FT = 25;
const FT = 0.3048;
const SIDE_PITCH = -15;
const NADIR_PITCH = -90;
const SIDE_SPEED = 2;     // m/s around a pole
const TRANSIT_SPEED = 5;  // m/s between poles
const M_PER_DEG_LAT = 111320;

// DJI aircraft / camera codes (DJI WPML): Matrice 4T = 99-1, Matrice 4T camera = 89.
const M4T_DRONE = { enum: 99, sub: 1 };
const M4T_CAMERA = { enum: 89, sub: 0 };

export type ShotKind = '0' | '90' | '180' | '270' | 'nadir' | 'climb' | 'transit' | 'descend';
export interface Waypoint {
  lat: number; lng: number;
  heightM: number;          // above takeoff
  heading: number | null;   // aircraft yaw, degrees from north (-180..180); null = keep heading
  pitch: number | null;     // gimbal pitch for the photo
  photo: string | null;     // photo file suffix, null = no photo
  kind: ShotKind;
  poleIndex: number;
  speed: number;
}

export const ftToM = (ft: number) => ft * FT;

/** Compass bearing (deg, 0..360) from a to b. */
function bearing(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const toRad = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * toRad) * Math.cos(b.lat * toRad);
  const x = Math.cos(a.lat * toRad) * Math.sin(b.lat * toRad) - Math.sin(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.cos((b.lng - a.lng) * toRad);
  return ((Math.atan2(y, x) / toRad) + 360) % 360;
}
const signed = (deg: number) => { const d = ((deg + 180) % 360 + 360) % 360 - 180; return d === -180 ? 180 : d; };
function distM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const dx = (b.lng - a.lng) * M_PER_DEG_LAT * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180);
  const dy = (b.lat - a.lat) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

/** Point offset from a pole by (north, east) meters. */
function offset(p: { lat: number; lng: number }, northM: number, eastM: number) {
  return { lat: p.lat + northM / M_PER_DEG_LAT, lng: p.lng + eastM / (M_PER_DEG_LAT * Math.cos(p.lat * Math.PI / 180)) };
}

/** Order poles so the drone flies a short path: start at one end of the line, then always go to the nearest pole not yet flown. */
export function orderPoles<T extends { lat: number; lng: number }>(poles: T[]): T[] {
  if (poles.length < 3) return [...poles];
  let a = 0, b = 1, best = -1;
  for (let i = 0; i < poles.length; i++) for (let j = i + 1; j < poles.length; j++) {
    const d = distM(poles[i], poles[j]); if (d > best) { best = d; a = i; b = j; }
  }
  // start from the end pole that is farther west (or farther south if tied)
  const start = poles[a].lng < poles[b].lng || (poles[a].lng === poles[b].lng && poles[a].lat < poles[b].lat) ? a : b;
  const left = poles.map((_, i) => i).filter((i) => i !== start);
  const out = [poles[start]];
  let cur = start;
  while (left.length) {
    let k = 0;
    for (let i = 1; i < left.length; i++) if (distM(poles[left[i]], poles[cur]) < distM(poles[left[k]], poles[cur])) k = i;
    cur = left.splice(k, 1)[0]; out.push(poles[cur]);
  }
  return out;
}

export function planWaypoints(poles: FlightPole[], opts: FlightPlanOptions = {}): Waypoint[] {
  const hFt = opts.poleHeightFt ?? DEFAULT_POLE_HEIGHT_FT;
  const sFt = opts.standoffFt ?? DEFAULT_STANDOFF_FT;
  const side = ftToM(hFt), top = ftToM(hFt + NADIR_ABOVE_TOP_FT), transit = ftToM(hFt + TRANSIT_ABOVE_TOP_FT);
  const standoff = ftToM(sFt);
  const ordered = orderPoles(poles.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng)));
  const wps: Waypoint[] = [];
  const sides: { kind: ShotKind; n: number; e: number }[] = [
    { kind: '0', n: standoff, e: 0 }, { kind: '90', n: 0, e: standoff },
    { kind: '180', n: -standoff, e: 0 }, { kind: '270', n: 0, e: -standoff },
  ];
  ordered.forEach((pole, pi) => {
    const tag = 'P' + (pi + 1);
    const north = offset(pole, standoff, 0);
    if (pi > 0) {
      // arrive above the north side at the safe transit height, then come down to pole-top height
      wps.push({ ...north, heightM: transit, heading: null, pitch: null, photo: null, kind: 'transit', poleIndex: pi, speed: TRANSIT_SPEED });
      wps.push({ ...north, heightM: side, heading: null, pitch: null, photo: null, kind: 'descend', poleIndex: pi, speed: SIDE_SPEED });
    }
    for (const s of sides) {
      const at = offset(pole, s.n, s.e);
      const yaw = signed(bearing(at, pole)); // nose pointed straight at the pole
      wps.push({ ...at, heightM: side, heading: yaw, pitch: SIDE_PITCH, photo: tag + '_' + s.kind + 'deg', kind: s.kind, poleIndex: pi, speed: SIDE_SPEED });
    }
    wps.push({ lat: pole.lat, lng: pole.lng, heightM: top, heading: null, pitch: NADIR_PITCH, photo: tag + '_nadir', kind: 'nadir', poleIndex: pi, speed: SIDE_SPEED });
    if (pi < ordered.length - 1) {
      wps.push({ lat: pole.lat, lng: pole.lng, heightM: transit, heading: null, pitch: null, photo: null, kind: 'climb', poleIndex: pi, speed: SIDE_SPEED });
    }
  });
  return wps;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f6 = (n: number) => n.toFixed(7);
const f2 = (n: number) => n.toFixed(2);
const f1 = (n: number) => (Math.round(n * 10) / 10).toFixed(1);

function missionConfig(transitM: number) {
  return `    <wpml:missionConfig>
      <wpml:flyToWaylineMode>safely</wpml:flyToWaylineMode>
      <wpml:finishAction>goHome</wpml:finishAction>
      <wpml:exitOnRCLost>executeLostAction</wpml:exitOnRCLost>
      <wpml:executeRCLostAction>goBack</wpml:executeRCLostAction>
      <wpml:takeOffSecurityHeight>${f1(Math.max(20, transitM))}</wpml:takeOffSecurityHeight>
      <wpml:globalTransitionalSpeed>${TRANSIT_SPEED}</wpml:globalTransitionalSpeed>
      <wpml:droneInfo>
        <wpml:droneEnumValue>${M4T_DRONE.enum}</wpml:droneEnumValue>
        <wpml:droneSubEnumValue>${M4T_DRONE.sub}</wpml:droneSubEnumValue>
      </wpml:droneInfo>
      <wpml:payloadInfo>
        <wpml:payloadEnumValue>${M4T_CAMERA.enum}</wpml:payloadEnumValue>
        <wpml:payloadSubEnumValue>${M4T_CAMERA.sub}</wpml:payloadSubEnumValue>
        <wpml:payloadPositionIndex>0</wpml:payloadPositionIndex>
      </wpml:payloadInfo>
    </wpml:missionConfig>`;
}

function headingXml(w: Waypoint, indent: string) {
  if (w.heading == null) return `${indent}<wpml:waypointHeadingParam>
${indent}  <wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>
${indent}  <wpml:waypointHeadingAngle>0</wpml:waypointHeadingAngle>
${indent}  <wpml:waypointHeadingPathMode>followBadArc</wpml:waypointHeadingPathMode>
${indent}</wpml:waypointHeadingParam>`;
  return `${indent}<wpml:waypointHeadingParam>
${indent}  <wpml:waypointHeadingMode>smoothTransition</wpml:waypointHeadingMode>
${indent}  <wpml:waypointHeadingAngle>${f1(w.heading)}</wpml:waypointHeadingAngle>
${indent}  <wpml:waypointHeadingPathMode>followBadArc</wpml:waypointHeadingPathMode>
${indent}</wpml:waypointHeadingParam>`;
}

function actionsXml(w: Waypoint, i: number, indent: string) {
  if (!w.photo) return '';
  return `
${indent}<wpml:actionGroup>
${indent}  <wpml:actionGroupId>${i}</wpml:actionGroupId>
${indent}  <wpml:actionGroupStartIndex>${i}</wpml:actionGroupStartIndex>
${indent}  <wpml:actionGroupEndIndex>${i}</wpml:actionGroupEndIndex>
${indent}  <wpml:actionGroupMode>sequence</wpml:actionGroupMode>
${indent}  <wpml:actionTrigger>
${indent}    <wpml:actionTriggerType>reachPoint</wpml:actionTriggerType>
${indent}  </wpml:actionTrigger>
${indent}  <wpml:action>
${indent}    <wpml:actionId>0</wpml:actionId>
${indent}    <wpml:actionActuatorFunc>gimbalRotate</wpml:actionActuatorFunc>
${indent}    <wpml:actionActuatorFuncParam>
${indent}      <wpml:gimbalHeadingYawBase>north</wpml:gimbalHeadingYawBase>
${indent}      <wpml:gimbalRotateMode>absoluteAngle</wpml:gimbalRotateMode>
${indent}      <wpml:gimbalPitchRotateEnable>1</wpml:gimbalPitchRotateEnable>
${indent}      <wpml:gimbalPitchRotateAngle>${w.pitch}</wpml:gimbalPitchRotateAngle>
${indent}      <wpml:gimbalRollRotateEnable>0</wpml:gimbalRollRotateEnable>
${indent}      <wpml:gimbalRollRotateAngle>0</wpml:gimbalRollRotateAngle>
${indent}      <wpml:gimbalYawRotateEnable>0</wpml:gimbalYawRotateEnable>
${indent}      <wpml:gimbalYawRotateAngle>0</wpml:gimbalYawRotateAngle>
${indent}      <wpml:gimbalRotateTimeEnable>0</wpml:gimbalRotateTimeEnable>
${indent}      <wpml:gimbalRotateTime>0</wpml:gimbalRotateTime>
${indent}      <wpml:payloadPositionIndex>0</wpml:payloadPositionIndex>
${indent}    </wpml:actionActuatorFuncParam>
${indent}  </wpml:action>
${indent}  <wpml:action>
${indent}    <wpml:actionId>1</wpml:actionId>
${indent}    <wpml:actionActuatorFunc>takePhoto</wpml:actionActuatorFunc>
${indent}    <wpml:actionActuatorFuncParam>
${indent}      <wpml:fileSuffix>${esc(w.photo)}</wpml:fileSuffix>
${indent}      <wpml:payloadPositionIndex>0</wpml:payloadPositionIndex>
${indent}      <wpml:payloadLensIndex>wide,ir</wpml:payloadLensIndex>
${indent}      <wpml:useGlobalPayloadLensIndex>0</wpml:useGlobalPayloadLensIndex>
${indent}    </wpml:actionActuatorFuncParam>
${indent}  </wpml:action>
${indent}</wpml:actionGroup>`;
}

const turnXml = (indent: string) => `${indent}<wpml:waypointTurnParam>
${indent}  <wpml:waypointTurnMode>toPointAndStopWithDiscontinuityCurvature</wpml:waypointTurnMode>
${indent}  <wpml:waypointTurnDampingDist>0</wpml:waypointTurnDampingDist>
${indent}</wpml:waypointTurnParam>`;

export function buildTemplateKml(wps: Waypoint[], opts: FlightPlanOptions = {}, now = Date.now()) {
  const transitM = ftToM((opts.poleHeightFt ?? DEFAULT_POLE_HEIGHT_FT) + TRANSIT_ABOVE_TOP_FT);
  const marks = wps.map((w, i) => `      <Placemark>
        <Point>
          <coordinates>${f6(w.lng)},${f6(w.lat)}</coordinates>
        </Point>
        <wpml:index>${i}</wpml:index>
        <wpml:ellipsoidHeight>${f2(w.heightM)}</wpml:ellipsoidHeight>
        <wpml:height>${f2(w.heightM)}</wpml:height>
        <wpml:useGlobalHeight>0</wpml:useGlobalHeight>
        <wpml:useGlobalSpeed>0</wpml:useGlobalSpeed>
        <wpml:waypointSpeed>${w.speed}</wpml:waypointSpeed>
        <wpml:useGlobalHeadingParam>${w.heading == null ? 1 : 0}</wpml:useGlobalHeadingParam>
${headingXml(w, '        ')}
        <wpml:useGlobalTurnParam>1</wpml:useGlobalTurnParam>
        <wpml:gimbalPitchAngle>${w.pitch ?? 0}</wpml:gimbalPitchAngle>${actionsXml(w, i, '        ')}
      </Placemark>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:wpml="http://www.dji.com/wpmz/1.0.2">
  <Document>
    <wpml:author>GridView UAS Services</wpml:author>
    <wpml:createTime>${now}</wpml:createTime>
    <wpml:updateTime>${now}</wpml:updateTime>
${missionConfig(transitM)}
    <Folder>
      <wpml:templateType>waypoint</wpml:templateType>
      <wpml:templateId>0</wpml:templateId>
      <wpml:waylineCoordinateSysParam>
        <wpml:coordinateMode>WGS84</wpml:coordinateMode>
        <wpml:heightMode>relativeToStartPoint</wpml:heightMode>
        <wpml:positioningType>GPS</wpml:positioningType>
      </wpml:waylineCoordinateSysParam>
      <wpml:autoFlightSpeed>${TRANSIT_SPEED}</wpml:autoFlightSpeed>
      <wpml:globalHeight>${f2(ftToM(opts.poleHeightFt ?? DEFAULT_POLE_HEIGHT_FT))}</wpml:globalHeight>
      <wpml:caliFlightEnable>0</wpml:caliFlightEnable>
      <wpml:gimbalPitchMode>usePointSetting</wpml:gimbalPitchMode>
      <wpml:globalWaypointHeadingParam>
        <wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>
        <wpml:waypointHeadingAngle>0</wpml:waypointHeadingAngle>
        <wpml:waypointHeadingPathMode>followBadArc</wpml:waypointHeadingPathMode>
      </wpml:globalWaypointHeadingParam>
      <wpml:globalWaypointTurnMode>toPointAndStopWithDiscontinuityCurvature</wpml:globalWaypointTurnMode>
      <wpml:globalUseStraightLine>1</wpml:globalUseStraightLine>
${marks}
      <wpml:payloadParam>
        <wpml:payloadPositionIndex>0</wpml:payloadPositionIndex>
        <wpml:imageFormat>wide,ir</wpml:imageFormat>
      </wpml:payloadParam>
    </Folder>
  </Document>
</kml>
`;
}

export function buildWaylinesWpml(wps: Waypoint[], opts: FlightPlanOptions = {}) {
  const transitM = ftToM((opts.poleHeightFt ?? DEFAULT_POLE_HEIGHT_FT) + TRANSIT_ABOVE_TOP_FT);
  let dist = 0;
  for (let i = 1; i < wps.length; i++) dist += distM(wps[i - 1], wps[i]) + Math.abs(wps[i].heightM - wps[i - 1].heightM);
  const duration = dist / 3 + wps.filter((w) => w.photo).length * 4;
  const marks = wps.map((w, i) => `      <Placemark>
        <Point>
          <coordinates>${f6(w.lng)},${f6(w.lat)}</coordinates>
        </Point>
        <wpml:index>${i}</wpml:index>
        <wpml:executeHeight>${f2(w.heightM)}</wpml:executeHeight>
        <wpml:waypointSpeed>${w.speed}</wpml:waypointSpeed>
${headingXml(w, '        ')}
${turnXml('        ')}
        <wpml:useStraightLine>1</wpml:useStraightLine>${actionsXml(w, i, '        ')}
      </Placemark>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:wpml="http://www.dji.com/wpmz/1.0.2">
  <Document>
${missionConfig(transitM)}
    <Folder>
      <wpml:templateId>0</wpml:templateId>
      <wpml:executeHeightMode>relativeToStartPoint</wpml:executeHeightMode>
      <wpml:waylineId>0</wpml:waylineId>
      <wpml:distance>${f1(dist)}</wpml:distance>
      <wpml:duration>${f1(duration)}</wpml:duration>
      <wpml:autoFlightSpeed>${TRANSIT_SPEED}</wpml:autoFlightSpeed>
${marks}
    </Folder>
  </Document>
</kml>
`;
}

// ---- minimal ZIP writer (stored, no compression) so the app needs no extra library ----
let CRC_TABLE: Uint32Array | null = null;
function crc32(data: Uint8Array) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zipStore(files: { name: string; data: Uint8Array }[], date = new Date()): Uint8Array {
  const enc = new TextEncoder();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts: Uint8Array[] = []; const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name); const crc = crc32(f.data); const size = f.data.length;
    const lh = new Uint8Array(30 + name.length); const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true); lv.setUint16(12, dosDate, true); lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true); lv.setUint32(22, size, true); lv.setUint16(26, name.length, true); lv.setUint16(28, 0, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length); const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true); cv.setUint32(24, size, true); cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true); ch.set(name, 46);
    parts.push(lh, f.data); central.push(ch);
    offset += lh.length + size;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22); const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22); let p = 0;
  for (const x of [...parts, ...central, end]) { out.set(x, p); p += x.length; }
  return out;
}

export interface FlightPlanResult { kmz: Uint8Array; waypoints: Waypoint[]; poles: number; photos: number }

/** Build the DJI Pilot 2 .kmz for one pole or a list of poles. */
export function buildFlightPlanKmz(poles: FlightPole[], opts: FlightPlanOptions = {}): FlightPlanResult {
  const waypoints = planWaypoints(poles, opts);
  if (!waypoints.length) throw new Error('No poles with GPS to plan.');
  const enc = new TextEncoder();
  const kmz = zipStore([
    { name: 'wpmz/template.kml', data: enc.encode(buildTemplateKml(waypoints, opts)) },
    { name: 'wpmz/waylines.wpml', data: enc.encode(buildWaylinesWpml(waypoints, opts)) },
  ]);
  return { kmz, waypoints, poles: new Set(waypoints.map((w) => w.poleIndex)).size, photos: waypoints.filter((w) => w.photo).length };
}

export const safeFileName = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'Poles';

/** Make the .kmz and save it (download on the web, share sheet in the phone app). */
export async function downloadFlightPlan(poles: FlightPole[], opts: FlightPlanOptions = {}) {
  const r = buildFlightPlanKmz(poles, opts);
  const { download } = await import('./inventory');
  const name = 'GridView_DJI_Pilot2_' + safeFileName(opts.name ?? 'Poles') + '_' + new Date().toLocaleDateString('en-CA', { timeZone: 'America/Detroit' }) + '.kmz';
  await download(new Blob([r.kmz as BlobPart], { type: 'application/vnd.google-earth.kmz' }), name);
  return { ...r, name };
}
