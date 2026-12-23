import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase, BUCKET } from '../lib/supabase';
import type { Company, Photo, Profile, Severity } from '../lib/types';
import { SEV_COLOR, SEV_LABEL, SEV_RANK } from '../lib/types';
import { NETA_DESC, NETA_ORDER, NETA_PICK, NETA_SHORT } from '../lib/neta';
import NetaDeltaReadout from './NetaDeltaReadout';
import { fmtTime } from '../lib/media';
import { canEditPhoto, deletePhoto } from '../lib/tags';
import EditPhoto from './EditPhoto';
import { groupPoles, pickMain, isNadir, type Pole } from '../lib/poles';
import InventoryReview from './InventoryReview';
import { loadInventory, matchInvPole, STATUS_LABEL, type InvAnchor, type InvItem, type InvPole } from '../lib/inventory';
import Callouts, { LabelsToggle, useLabelsPref, type Callout } from './Callouts';
import { toCallout } from '../lib/inventory';
import PhotoLightbox from './PhotoLightbox';
import { slotOf, poleChecklist, missingText, INVENTORY_SLOTS, SLOTS, SLOT_LABEL, type Checklist, type Slot } from '../lib/angles';
import AngleChecklist from './AngleChecklist';
import FlightPlanExport from './FlightPlanExport';
import type { WorkspaceSection } from './NavDrawer';
import PoleDirectoryView from './PoleDirectoryView';
import FleetAnalyticsView from './FleetAnalyticsView';
import NetaReferenceView from './NetaReferenceView';
import ReportsView from './ReportsView';
import { buildFlagshipReport, openReportHtml } from '../lib/flagshipReport';
import { loadRusUnits } from '../lib/inventory';
import {
  AlertTriangleIcon, ChevronLeftIcon, ChevronRightIcon, ClipboardListIcon, CloseIcon,
  CompassIcon, EditIcon, FileSpreadsheetIcon, LayersIcon, MaximizeIcon, NavigationIcon, PlaneIcon,
  SearchIcon, SlidersIcon, TrashIcon,
} from './Icons';

const PAGE = 1000;
const MAX_ROWS = 20000;

type BasemapId = 'satellite' | 'hybrid' | 'streets';

export default function MapView({
  profile,
  companies,
  db = supabase,
  demo = false,
  section = 'map',
  onSelectSection,
  onOpenInvExport,
}: {
  profile: Profile;
  companies: Company[];
  db?: SupabaseClient;
  demo?: boolean;
  section?: WorkspaceSection;
  onSelectSection?: (s: WorkspaceSection) => void;
  onOpenInvExport?: () => void;
}) {
  const staff = !demo && profile.role !== 'customer';
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [fCo, setFCo] = useState('');
  const [fTerr, setFTerr] = useState('');
  const [fCir, setFCir] = useState('');
  const [fSev, setFSev] = useState<Severity | ''>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [basemap, setBasemap] = useState<BasemapId>('satellite');
  const [layersOpen, setLayersOpen] = useState(false);
  const [selId, setSelId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Photo | null>(null);
  const [pilots, setPilots] = useState<Record<string, string>>({});
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.LayerGroup | null>(null);
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null);
  const fittedRef = useRef(false);
  const spliceRef = useRef<L.LayerGroup | null>(null);
  const markerById = useRef(new Map<string, L.Marker>());
  const selPoleRef = useRef<string | null>(null);
  const [inv, setInv] = useState<{ poles: InvPole[]; items: InvItem[]; anchors: InvAnchor[] }>({ poles: [], items: [], anchors: [] });
  const [invOpen, setInvOpen] = useState(false);

  useEffect(() => { loadInventory(db).then(setInv).catch(() => {}); }, [db]);

  // load photos (RLS scopes customers to their company)
  useEffect(() => {
    let cancel = false;
    (async () => {
      const all: Photo[] = [];
      for (let off = 0; off < MAX_ROWS; off += PAGE) {
        const { data, error } = await db.from('photos').select('*').order('taken_at', { ascending: false, nullsFirst: false }).range(off, off + PAGE - 1);
        if (error) { if (!cancel) setErr(error.message); break; }
        all.push(...(data as Photo[]));
        if (!data || data.length < PAGE) break;
      }
      if (cancel) return;
      setPhotos(all);
      setLoading(false);
      const want = new URLSearchParams(window.location.search).get('photo');
      if (want && all.some((p) => p.id === want)) setSelId(want);
      const ids = [...new Set(all.map((p) => p.pilot_id).filter((x): x is string => Boolean(x)))];
      if (ids.length && !demo) {
        const { data } = await db.rpc('pilot_names', { ids });
        if (!cancel && data) setPilots(Object.fromEntries((data as { id: string; full_name: string }[]).map((r) => [r.id, r.full_name])));
      }
    })();
    return () => { cancel = true; };
  }, [db, demo]);

  // init map
  useEffect(() => {
    if (!mapEl.current || mapRef.current) return;
    const map = L.map(mapEl.current, { zoomControl: false, attributionControl: true, maxZoom: 20 }).setView([41.78, -83.57], 10);
    const baseGroup = L.layerGroup().addTo(map);
    L.control.zoom({ position: 'bottomright' }).addTo(map);
    const cluster = L.markerClusterGroup({
      showCoverageOnHover: false, maxClusterRadius: 50, spiderfyOnMaxZoom: true,
      iconCreateFunction: (c) => {
        const worst = c.getAllChildMarkers().reduce((w, m) => Math.max(w, SEV_RANK[(m.options as { sev?: Severity }).sev ?? 'none']), 0);
        const sev = (['none', 'low', 'medium', 'high'] as Severity[])[worst];
        return L.divIcon({
          className: '', iconSize: [60, 64], iconAnchor: [30, 58],
          html: '<div class="clp" title="' + c.getChildCount() + ' poles">' + poleSvg(SEV_COLOR[sev], 38, 56) + '<b>' + c.getChildCount() + '</b></div>',
        });
      },
    });
    map.addLayer(cluster);
    const splices = L.layerGroup().addTo(map);
    mapRef.current = map;
    baseLayerRef.current = baseGroup;
    clusterRef.current = cluster;
    spliceRef.current = splices;
    return () => {
      map.remove();
      mapRef.current = null;
      baseLayerRef.current = null;
      clusterRef.current = null;
      spliceRef.current = null;
    };
  }, []);

  // swap basemap tiles cleanly
  useEffect(() => {
    const grp = baseLayerRef.current;
    if (!grp) return;
    grp.clearLayers();
    if (basemap === 'satellite' || basemap === 'hybrid') {
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 20, maxNativeZoom: 19, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
      }).addTo(grp);
    }
    if (basemap === 'hybrid') {
      L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 20, maxNativeZoom: 19, opacity: 0.85,
      }).addTo(grp);
      L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 20, maxNativeZoom: 19, opacity: 0.9,
      }).addTo(grp);
    }
    if (basemap === 'streets') {
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 20, maxNativeZoom: 19, attribution: 'Map © Esri, HERE, Garmin, OpenStreetMap',
      }).addTo(grp);
    }
  }, [basemap]);

  // invalidate Leaflet size when switching back to Map section
  useEffect(() => {
    if (section === 'map' && mapRef.current) {
      const t = setTimeout(() => mapRef.current?.invalidateSize(), 60);
      return () => clearTimeout(t);
    }
  }, [section]);

  // options for filters
  const scoped = useMemo(() => photos.filter((p) => !fCo || p.company_id === fCo), [photos, fCo]);
  const terrOpts = useMemo(() => uniq(scoped.map((p) => p.territory)), [scoped]);
  const cirOpts = useMemo(() => uniq(scoped.filter((p) => !fTerr || p.territory === fTerr).map((p) => p.circuit)), [scoped, fTerr]);

  const activeFilterCount = [fCo, fTerr, fCir, fSev, from, to].filter(Boolean).length;

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const fromT = from ? new Date(from + 'T00:00:00').getTime() : -Infinity;
    const toT = to ? new Date(to + 'T23:59:59').getTime() : Infinity;
    return scoped.filter((p) => {
      if (fTerr && p.territory !== fTerr) return false;
      if (fCir && p.circuit !== fCir) return false;
      if (fSev && p.severity !== fSev) return false;
      const t = new Date(p.taken_at ?? p.created_at).getTime();
      if (t < fromT || t > toT) return false;
      if (needle && !(`${p.circuit ?? ''} ${p.territory ?? ''} ${p.issue ?? ''}`.toLowerCase().includes(needle))) return false;
      return true;
    });
  }, [scoped, q, fTerr, fCir, fSev, from, to]);

  const poles = useMemo(() => groupPoles(scoped), [scoped]);
  const poleOf = useMemo(() => { const m = new Map<string, Pole>(); poles.forEach((pl) => pl.photos.forEach((ph) => m.set(ph.id, pl))); return m; }, [poles]);
  const visible = useMemo(() => {
    const ok = new Set(filtered.map((p) => p.id));
    return poles.map((pl) => ({ pole: pl, hits: pl.photos.filter((ph) => ok.has(ph.id)) })).filter((v) => v.hits.length);
  }, [poles, filtered]);
  const invOf = useMemo(() => { const m = new Map<string, InvPole>(); if (inv.poles.length) poles.forEach((pl) => { const ip = matchInvPole(inv.poles, pl); if (ip) m.set(pl.id, ip); }); return m; }, [poles, inv.poles]);
  const selPole = selId ? poleOf.get(selId) ?? null : null;
  const selInv = selPole ? invOf.get(selPole.id) ?? null : null;

  // highlight selected pole marker
  useEffect(() => {
    const prev = selPoleRef.current, cur = selPole?.id ?? null;
    selPoleRef.current = cur;
    const set = (id: string | null, on: boolean) => {
      const mk = id ? markerById.current.get(id) : null; if (!mk) return;
      mk.setZIndexOffset(on ? 1000 : 0);
      mk.getElement()?.querySelector('.pole')?.classList.toggle('on', on);
    };
    if (prev !== cur) set(prev, false);
    set(cur, true);
  }, [selPole?.id, visible]);

  const canEditInv = (pl: Pole | null) => !!pl && !demo && (profile.role === 'owner' || (profile.role === 'pilot' && (!profile.company_id || profile.company_id === pl.company_id)));
  const sel = selPole?.photos.find((p) => p.id === selId) ?? null;
  const angOf = useMemo(() => { const m = new Map<string, Checklist>(); poles.forEach((pl) => m.set(pl.id, poleChecklist(pl.photos))); return m; }, [poles]);
  const invAllowed = !!selPole && (!!selInv || canEditInv(selPole));
  const selSlot = sel ? slotOf(sel) : null;
  const onInvPhoto = !!selSlot && INVENTORY_SLOTS.has(selSlot);
  const invTarget = selPole ? (selPole.photos.find((p) => slotOf(p) === '0') ?? selPole.photos.find((p) => slotOf(p) === '180') ?? null) : null;
  const onThermalPhoto = !!sel && (sel.is_thermal || selSlot === 'thermal');
  const onCalloutPhoto = onInvPhoto || onThermalPhoto;

  const callouts = useMemo<Callout[]>(() => {
    if (!sel || !onCalloutPhoto) return [];
    const byId = new Map(inv.items.map((i) => [i.id, i]));
    return inv.anchors.filter((a) => a.photo_id === sel.id).flatMap((a) => {
      const it = byId.get(a.item_id);
      if (!it || it.status === 'rejected' || a.status === 'rejected') return [];
      if (!staff && !demo && it.status !== 'confirmed') return [];
      return [toCallout(a, it)];
    });
  }, [sel, onCalloutPhoto, inv.items, inv.anchors, staff, demo]);

  const setSlot = async (p: Photo, slot: Slot | null) => {
    const { data, error } = await db.from('photos').update({ angle_slot: slot, angle_source: 'manual' }).eq('id', p.id).select().single();
    if (error) throw error;
    setPhotos((ps) => ps.map((x) => (x.id === p.id ? (data as Photo) : x)));
  };

  // draw markers (one 2D pole silhouette per pole)
  useEffect(() => {
    const cluster = clusterRef.current, map = mapRef.current;
    if (!cluster || !map) return;
    cluster.clearLayers();
    markerById.current.clear();
    const markers = visible.map(({ pole, hits }) => {
      const sev = hits.reduce<Severity>((w, p) => (SEV_RANK[p.severity] > SEV_RANK[w] ? p.severity : w), 'none');
      const m = L.marker([pole.lat, pole.lng], {
        sev, title: 'Pole · ' + NETA_PICK[sev], alt: 'Pole · ' + NETA_PICK[sev],
        icon: L.divIcon({
          className: '', iconSize: [48, 56], iconAnchor: [24, 54],
          html: '<div class="pole' + (selPoleRef.current === pole.id ? ' on' : '') + '" data-pole="' + pole.id + '" data-sev="' + sev + '">' + poleSvg(SEV_COLOR[sev], 30, 44) + invBadge(invOf.get(pole.id)) + (staff ? angBadge(angOf.get(pole.id)) : '') + '</div>',
        }),
        zIndexOffset: selPoleRef.current === pole.id ? 1000 : 0,
      } as L.MarkerOptions);
      markerById.current.set(pole.id, m);
      m.on('click', () => setSelId((hits.length === pole.photos.length ? pole.main : pickMain(hits)).id));
      return m;
    });
    cluster.addLayers(markers);
    if (markers.length && (!fittedRef.current || q || fTerr || fCir || fCo)) {
      map.fitBounds(cluster.getBounds(), { padding: [56, 56], maxZoom: 17 });
      fittedRef.current = true;
    }
  }, [visible, q, fTerr, fCir, fCo, invOf, angOf, staff]);

  // splice markers
  useEffect(() => {
    const layer = spliceRef.current; if (!layer) return;
    layer.clearLayers();
    const okPole = new Set(visible.map((v) => invOf.get(v.pole.id)?.id).filter(Boolean));
    for (const it of inv.items) {
      if (it.kind !== 'splice' || it.status === 'rejected' || it.lat == null || it.lng == null || !okPole.has(it.pole_id)) continue;
      if (!staff && !demo && it.status !== 'confirmed') continue;
      const mk = L.marker([it.lat, it.lng], {
        title: 'Splice' + (it.status === 'confirmed' ? '' : ' (AI suggestion)'), zIndexOffset: 500,
        icon: L.divIcon({ className: '', iconSize: [24, 24], iconAnchor: [12, 12], html: '<div class="splm' + (it.status === 'confirmed' ? '' : ' sug') + '" data-splice="' + it.id + '">S</div>' }),
      });
      mk.on('click', () => { const v = visible.find((x) => invOf.get(x.pole.id)?.id === it.pole_id); if (v) setSelId((it.photo_id && v.pole.photos.some((p) => p.id === it.photo_id) ? it.photo_id : v.pole.main.id)); });
      layer.addLayer(mk);
    }
  }, [inv.items, visible, invOf, staff, demo]);

  const coName = (id: string) => companies.find((c) => c.id === id)?.name ?? '—';
  const st = useMemo(() => {
    let issues = 0, high = 0, medium = 0, low = 0;
    for (const v of visible) {
      const w = v.hits.reduce<Severity>((best, p) => (SEV_RANK[p.severity] > SEV_RANK[best] ? p.severity : best), 'none');
      if (w !== 'none') issues++;
      if (w === 'high') high++;
      else if (w === 'medium') medium++;
      else if (w === 'low') low++;
    }
    return { poles: visible.length, issues, high, medium, low };
  }, [visible]);

  const clearFilters = () => { setQ(''); setFCo(''); setFTerr(''); setFCir(''); setFSev(''); setFrom(''); setTo(''); };

  const focusPoleOnMap = (pl: Pole, openSheet: boolean) => {
    onSelectSection?.('map');
    if (openSheet) setSelId(pl.main.id);
    setTimeout(() => {
      mapRef.current?.invalidateSize();
      mapRef.current?.setView([pl.lat, pl.lng], Math.max(mapRef.current.getZoom(), 18), { animate: true });
    }, 80);
  };

  return (
    <div className="gv-workspace">
      {/* Interactive Map Stage (kept mounted for instant view switching) */}
      <div className={'gv-map-stage' + (section === 'map' ? ' on' : '')}>
        <div ref={mapEl} id="map" />

        {/* Floating Top-Left Search + Filters HUD */}
        <div className="gv-hud-top">
          <div className="gv-hud-row">
            <div className="gv-map-search">
              <SearchIcon size={16} />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search circuit, territory, or issue…"
                aria-label="Search circuit or territory"
              />
              {q && (
                <button type="button" className="gv-clear-btn" onClick={() => setQ('')} aria-label="Clear search">✕</button>
              )}
            </div>

            <button
              type="button"
              className={'gv-hud-btn' + (filtersOpen || activeFilterCount > 0 ? ' act' : '')}
              onClick={() => { setFiltersOpen((v) => !v); setLayersOpen(false); }}
              aria-expanded={filtersOpen}
              aria-label="Toggle map filters"
            >
              <SlidersIcon size={16} />
              <span>Filters</span>
              {activeFilterCount > 0 && <span className="gv-hud-cnt tnum">{activeFilterCount}</span>}
            </button>

            <div className="gv-layer-wrap">
              <button
                type="button"
                className={'gv-hud-btn icon-only' + (layersOpen ? ' act' : '')}
                onClick={() => { setLayersOpen((v) => !v); setFiltersOpen(false); }}
                aria-expanded={layersOpen}
                aria-label="Switch map basemap"
                title="Map layers"
              >
                <LayersIcon size={16} />
              </button>
              {layersOpen && (
                <div className="gv-popover gv-layer-pop" role="menu" aria-label="Basemap layers">
                  <div className="gv-pop-lbl">Basemap</div>
                  {([
                    ['satellite', 'Satellite Imagery'],
                    ['hybrid', 'Hybrid (Roads & Labels)'],
                    ['streets', 'Street Map'],
                  ] as const).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={'gv-pop-opt' + (basemap === id ? ' on' : '')}
                      onClick={() => { setBasemap(id); setLayersOpen(false); }}
                    >
                      <span>{label}</span>
                      {basemap === id && <i className="gv-dot" style={{ background: 'var(--gold)' }} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Quick NETA severity filter chips */}
          <div className="gv-sev-strip" role="group" aria-label="Filter by NETA priority">
            <button type="button" className={'gv-schip' + (fSev === '' ? ' on' : '')} onClick={() => setFSev('')}>
              All <span className="tnum">{visible.length}</span>
            </button>
            {NETA_ORDER.map((k) => (
              <button
                key={k}
                type="button"
                className={'gv-schip' + (fSev === k ? ' on' : '')}
                onClick={() => setFSev(fSev === k ? '' : k)}
                title={NETA_DESC[k]}
              >
                <i className="gv-dot" style={{ background: SEV_COLOR[k] }} />
                <span>{NETA_SHORT[k]}</span>
              </button>
            ))}
          </div>

          {/* Collapsible Advanced Filter Drawer */}
          {filtersOpen && (
            <div className="gv-filter-panel">
              <div className="gv-fp-grid">
                {staff && (
                  <label className="gv-fp-fld">
                    <span>Company</span>
                    <select value={fCo} onChange={(e) => { setFCo(e.target.value); setFTerr(''); setFCir(''); }}>
                      <option value="">All companies</option>
                      {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </label>
                )}
                <label className="gv-fp-fld">
                  <span>Territory</span>
                  <select value={fTerr} onChange={(e) => { setFTerr(e.target.value); setFCir(''); }}>
                    <option value="">All territories</option>
                    {terrOpts.map((v) => <option key={v}>{v}</option>)}
                  </select>
                </label>
                <label className="gv-fp-fld">
                  <span>Circuit</span>
                  <select value={fCir} onChange={(e) => setFCir(e.target.value)}>
                    <option value="">All circuits</option>
                    {cirOpts.map((v) => <option key={v}>{v}</option>)}
                  </select>
                </label>
                <label className="gv-fp-fld">
                  <span>From Date</span>
                  <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="gv-fp-fld">
                  <span>To Date</span>
                  <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
              </div>
              <div className="gv-fp-ft">
                <span className="gv-muted tnum">
                  {filtered.length} photo{filtered.length === 1 ? '' : 's'} across {st.poles} pole{st.poles === 1 ? '' : 's'}
                </span>
                <div className="gv-fp-acts">
                  {activeFilterCount > 0 && (
                    <button type="button" className="gv-link-btn" onClick={clearFilters}>Reset all</button>
                  )}
                  <button type="button" className="gv-btn-primary xs" onClick={() => setFiltersOpen(false)}>Done</button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Floating Bottom-Left Compact Legend & Summary HUD (never collides with bottom-right zoom controls) */}
        <div className="gv-map-legend tnum" role="status">
          {loading ? (
            <span className="gv-leg-txt">Loading inspection poles…</span>
          ) : err ? (
            <span className="gv-leg-txt err">{err}</span>
          ) : (
            <>
              <button type="button" className="gv-leg-stat" onClick={() => onSelectSection?.('directory')} title="Open Pole Directory">
                <strong>{st.poles}</strong>
                <span>Poles</span>
              </button>
              <span className="gv-leg-div" />
              <button type="button" className="gv-leg-stat" onClick={() => setFSev(fSev === 'high' ? '' : 'high')} title={NETA_DESC.high}>
                <i className="gv-dot" style={{ background: SEV_COLOR.high }} />
                <strong>{st.high}</strong>
                <span>P1</span>
              </button>
              <button type="button" className="gv-leg-stat" onClick={() => setFSev(fSev === 'medium' ? '' : 'medium')} title={NETA_DESC.medium}>
                <i className="gv-dot" style={{ background: SEV_COLOR.medium }} />
                <strong>{st.medium}</strong>
                <span>P2</span>
              </button>
              <button type="button" className="gv-leg-stat" onClick={() => setFSev(fSev === 'low' ? '' : 'low')} title={NETA_DESC.low}>
                <i className="gv-dot" style={{ background: SEV_COLOR.low }} />
                <strong>{st.low}</strong>
                <span>P3</span>
              </button>
            </>
          )}
        </div>

        {!loading && !err && photos.length === 0 && (
          <div className="hint">{demo ? 'Demo data is unavailable right now — please try again shortly.' : staff ? 'No photos yet — use Upload to add some.' : 'No inspection photos yet.'}</div>
        )}
      </div>

      {/* Pole Directory View */}
      {section === 'directory' && (
        <PoleDirectoryView
          poles={poles}
          companies={companies}
          invOf={invOf}
          loading={loading}
          onSelectPole={(pl) => focusPoleOnMap(pl, true)}
          onLocatePole={(pl) => focusPoleOnMap(pl, false)}
        />
      )}

      {/* Fleet Summary & Analytics View */}
      {section === 'analytics' && (
        <FleetAnalyticsView
          poles={poles}
          photos={scoped}
          inv={inv}
          invOf={invOf}
          loading={loading}
          onSelectPole={(pl) => focusPoleOnMap(pl, true)}
          onOpenDirectory={() => onSelectSection?.('directory')}
        />
      )}

      {/* NETA Standards Reference View */}
      {section === 'neta' && (
        <NetaReferenceView onBackToMap={() => onSelectSection?.('map')} />
      )}

      {/* Reports & Exports View */}
      {section === 'reports' && (
        <ReportsView
          poles={poles}
          companies={companies}
          db={db}
          inv={inv}
          staff={staff}
          demo={demo}
          onOpenInvExport={onOpenInvExport}
          onBackToMap={() => onSelectSection?.('map')}
        />
      )}

      {/* Pole Detail Inspection Workspace Drawer */}
      <Sheet
        db={db}
        pole={selPole}
        photo={sel}
        onPick={setSelId}
        onClose={() => setSelId(null)}
        company={sel ? coName(sel.company_id) : ''}
        pilot={demo ? 'GridView UAS crew' : sel ? (sel.pilot_id && pilots[sel.pilot_id]) || '—' : ''}
        canEdit={!demo && !!sel && canEditPhoto(profile, sel)}
        onEdit={() => setEditing(sel)}
        report={{ inv, companies, staff, demo }}
        flightPlan={(staff || demo) && selPole ? { lat: selPole.lat, lng: selPole.lng, label: [selPole.photos.find((p) => p.circuit)?.circuit, selPole.photos.find((p) => p.territory)?.territory].filter(Boolean).join(' ') || 'Pole' } : null}
        inventory={invAllowed && onCalloutPhoto ? { label: selInv ? STATUS_LABEL[selInv.status] : 'Not started', status: selInv?.status ?? 'draft', open: () => setInvOpen(true) } : null}
        defects={selInv ? inv.items.filter((i) => i.pole_id === selInv.id && i.kind === 'defect' && i.status !== 'rejected' && (staff || demo || i.status === 'confirmed')) : []}
        invHint={invAllowed && !onInvPhoto ? { target: invTarget, onGo: () => invTarget && setSelId(invTarget.id) } : null}
        angles={staff && selPole ? angOf.get(selPole.id) ?? null : null}
        callouts={callouts}
        onSlot={!demo && sel && canEditPhoto(profile, sel) ? (slot) => setSlot(sel, slot) : null}
        onDeleted={(id) => {
          const rest = selPole?.photos.filter((x) => x.id !== id) ?? [];
          setPhotos((ps) => ps.filter((x) => x.id !== id));
          setSelId(rest.length ? pickMain(rest).id : null);
        }}
      />

      {invOpen && selPole && (
        <InventoryReview
          db={db}
          profile={profile}
          pole={selPole}
          company={coName(selPole.company_id)}
          inv={selInv}
          items={selInv ? inv.items.filter((i) => i.pole_id === selInv.id) : []}
          anchors={selInv ? inv.anchors.filter((a) => inv.items.some((i) => i.id === a.item_id && i.pole_id === selInv.id)) : []}
          canEdit={canEditInv(selPole)}
          demo={demo}
          onClose={() => setInvOpen(false)}
          onChanged={(np, ni, na, refreshPhotos) => {
            if (refreshPhotos && np?.photo_ids?.length) {
              db.from('photos').select('*').in('id', np.photo_ids).then(({ data }) => {
                if (!data?.length) return;
                const byId = new Map((data as Photo[]).map((p) => [p.id, p]));
                setPhotos((ps) => ps.map((x) => byId.get(x.id) ?? x));
              });
            }
            setInv((cur) => {
              if (!np) return cur;
              const poles = cur.poles.some((p) => p.id === np.id) ? cur.poles.map((p) => (p.id === np.id ? np : p)) : [...cur.poles, np];
              const old = new Set(cur.items.filter((i) => i.pole_id === np.id).map((i) => i.id));
              return {
                poles,
                items: [...cur.items.filter((i) => i.pole_id !== np.id), ...ni],
                anchors: na ? [...cur.anchors.filter((a) => !old.has(a.item_id)), ...na] : cur.anchors,
              };
            });
          }}
        />
      )}

      {!demo && editing && (
        <EditPhoto
          photo={editing}
          companies={companies}
          onClose={() => setEditing(null)}
          onSaved={(np) => {
            setPhotos((ps) => ps.map((x) => (x.id === np.id ? np : x)));
            setSelId(np.id);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

// 2D wood distribution pole: tall shaft, crossarm, three insulators. Dark outer outline + white inner outline so it
// reads on satellite, street and bright-sun views; the fill is the severity colour.
const POLE_SHAPES = '<rect x="12.5" y="9" width="7" height="38" rx="1.2"/><rect x="2" y="12" width="28" height="5.5" rx="1.2"/><circle cx="5.5" cy="8.5" r="2.6"/><circle cx="16" cy="5" r="2.6"/><circle cx="26.5" cy="8.5" r="2.6"/>';
function poleSvg(color: string, w: number, h: number) {
  return '<svg class="psv" viewBox="-2 0 36 49" width="' + w + '" height="' + h + '" aria-hidden="true" focusable="false">'
    + '<g fill="#0b1a33" stroke="#0b1a33" stroke-width="6.5" stroke-linejoin="round">' + POLE_SHAPES + '</g>'
    + '<g fill="#fff" stroke="#fff" stroke-width="3.5" stroke-linejoin="round">' + POLE_SHAPES + '</g>'
    + '<g fill="' + color + '">' + POLE_SHAPES + '</g></svg>';
}

function invBadge(ip?: InvPole) {
  if (!ip || ip.status === 'draft') return '';
  return ip.status === 'confirmed' ? '<span class="ib ok" title="Inventory confirmed">✓</span>' : '<span class="ib sug" title="Inventory needs review">•</span>';
}

function angBadge(c?: Checklist) {
  if (!c || c.complete) return '';
  return '<span class="ang" title="Missing angles: ' + missingText(c) + '">' + c.done + '/6</span>';
}

function uniq(v: (string | null)[]) {
  return [...new Set(v.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

type SheetTab = 'overview' | 'rus' | 'flight';

function PoleReportButton({ db, pole, report }: { db: SupabaseClient; pole: Pole; report: { inv: { poles: InvPole[]; items: InvItem[]; anchors: InvAnchor[] }; companies: Company[]; staff: boolean; demo: boolean } }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const run = async () => {
    if (busy) return;
    setBusy(true); setMsg('');
    let pre: Window | null = null;
    try { pre = window.open('', '_blank'); if (pre) pre.document.write('<!doctype html><title>Preparing report…</title><body style="font-family:Arial;background:#0d1b2a;color:#fff;padding:30px">Preparing your GridView report…</body>'); } catch { pre = null; }
    try {
      const units = await loadRusUnits(db).catch(() => []);
      const r = await buildFlagshipReport({ poles: [pole], companies: report.companies, inv: report.inv, db, demo: report.demo, staff: report.staff, scopeLabel: 'Single pole', units, onProgress: setMsg });
      const how = openReportHtml(r.html, r.filename, pre);
      setMsg(how === 'opened' ? '' : 'Pop-ups blocked: report downloaded as ' + r.filename);
    } catch (e) {
      try { pre?.close(); } catch { /* ignore */ }
      setMsg('Could not build the report: ' + ((e as Error).message || 'unknown error'));
    } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" className="gv-fp-shortcut" disabled={busy} onClick={run}>
        <span className="gv-inv-l">
          <FileSpreadsheetIcon size={17} />
          <span>
            <b>{busy ? (msg || 'Building report…') : 'Pole Inspection Report (PDF)'}</b>
            <small>Flagship GridView report for this pole · RGB + thermal · print or save as PDF</small>
          </span>
        </span>
        <ChevronRightIcon size={16} />
      </button>
      {!busy && msg && <span className="gv-muted">{msg}</span>}
    </>
  );
}

function Sheet({
  db, pole, photo, onPick, onClose, company, pilot, canEdit, onEdit, onDeleted,
  inventory, defects = [], invHint, angles, onSlot, callouts, flightPlan, report,
}: {
  db: SupabaseClient;
  pole: Pole | null;
  photo: Photo | null;
  callouts: Callout[];
  defects?: InvItem[];
  invHint: { target: Photo | null; onGo: () => void } | null;
  angles: Checklist | null;
  onSlot: ((slot: Slot | null) => Promise<void>) | null;
  onPick: (id: string) => void;
  onClose: () => void;
  company: string;
  pilot: string;
  canEdit: boolean;
  onEdit: () => void;
  onDeleted: (id: string) => void;
  inventory: { label: string; status: string; open: () => void } | null;
  flightPlan?: { lat: number; lng: number; label: string } | null;
  report?: { inv: { poles: InvPole[]; items: InvItem[]; anchors: InvAnchor[] }; companies: Company[]; staff: boolean; demo: boolean } | null;
}) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const urlsRef = useRef(urls); urlsRef.current = urls;
  const [fullOk, setFullOk] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [delErr, setDelErr] = useState('');
  const [deleting, setDeleting] = useState(false);
  const stripRef = useRef<HTMLDivElement>(null);
  const touchX = useRef<number | null>(null);
  const [labels, setLabels] = useLabelsPref();
  const [lbOpen, setLbOpen] = useState(false);
  const [slotOpen, setSlotOpen] = useState(false);
  const [slotBusy, setSlotBusy] = useState(false);
  const [slotErr, setSlotErr] = useState('');
  const [tab, setTab] = useState<SheetTab>('overview');

  useEffect(() => { setConfirmDel(false); setDelErr(''); setSlotOpen(false); setSlotErr(''); }, [photo?.id]);
  useEffect(() => { if (!photo) setLbOpen(false); }, [photo]);
  useEffect(() => { setTab('overview'); }, [pole?.id]);

  const saveSlot = async (s: Slot | null) => {
    if (!onSlot) return;
    setSlotBusy(true); setSlotErr('');
    try { await onSlot(s); setSlotOpen(false); } catch (e) { setSlotErr((e as Error).message); } finally { setSlotBusy(false); }
  };

  const sign = (paths: string[]) => {
    const need = [...new Set(paths)].filter((p) => !urlsRef.current[p]);
    if (!need.length) return;
    db.storage.from(BUCKET).createSignedUrls(need, 3600).then(({ data }) => {
      if (!data) return;
      setUrls((u) => ({ ...u, ...Object.fromEntries(data.filter((d) => d.signedUrl && d.path).map((d) => [d.path!, d.signedUrl as string])) }));
    });
  };
  useEffect(() => { if (pole) sign(pole.photos.map((p) => p.thumb_path ?? p.storage_path)); }, [pole?.id, pole?.photos.length, db]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (photo) sign([photo.storage_path]); }, [photo?.id, db]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = pole?.photos ?? (photo ? [photo] : []);
  const idx = photo ? Math.max(0, list.findIndex((p) => p.id === photo.id)) : 0;
  const go = (d: number) => { if (list.length > 1) onPick(list[(idx + d + list.length) % list.length].id); };

  useEffect(() => {
    stripRef.current?.querySelector<HTMLElement>('.th.on')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [photo?.id]);

  useEffect(() => {
    if (!photo) return;
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      if (lbOpen) return;
      if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const full = photo ? urls[photo.storage_path] ?? null : null;
  const thumb = photo ? urls[photo.thumb_path ?? photo.storage_path] ?? null : null;
  const s = photo?.severity ?? 'none';
  const n = list.length;
  const title = photo ? ([photo.circuit, photo.territory].filter(Boolean).join(' · ') || 'Untagged location') : '';

  return (
    <aside className={'sheet gv-sheet' + (photo ? ' open' : '')} aria-label="Pole inspection details">
      <div className="grab" />
      {photo && (
        <>
          <div className="gv-sh-hd">
            <div className="gv-sh-title">
              <div className="gv-sh-toprow">
                <span className="gv-sev-pill sm" style={{ background: SEV_COLOR[s] + '22', borderColor: SEV_COLOR[s] + '80', color: s === 'none' ? '#93c5fd' : SEV_COLOR[s] }}>
                  <i className="gv-dot" style={{ background: SEV_COLOR[s] }} />
                  {NETA_SHORT[s]}
                </span>
                {pole && <span className="gv-sh-id tnum">ID {pole.id.slice(0, 8)}</span>}
              </div>
              <h3>{title}</h3>
              <div className="gv-sh-sub tnum">
                {company}
                {n > 1 ? ` · ${n} photos` : ''}
                {photo.has_gps && photo.lat != null && photo.lng != null ? ` · ${photo.lat.toFixed(5)}, ${photo.lng.toFixed(5)}` : ''}
              </div>
            </div>
            <button type="button" className="gv-icon-btn" onClick={onClose} aria-label="Close pole panel">
              <CloseIcon size={18} />
            </button>
          </div>

          <div className="gv-sh-tabs" role="tablist" aria-label="Pole detail sections">
            <button type="button" role="tab" aria-selected={tab === 'overview'} className={'gv-sht' + (tab === 'overview' ? ' on' : '')} onClick={() => setTab('overview')}>
              Inspection
            </button>
            {(inventory || invHint || angles) && (
              <button type="button" role="tab" aria-selected={tab === 'rus'} className={'gv-sht' + (tab === 'rus' ? ' on' : '')} onClick={() => setTab('rus')}>
                RUS &amp; Angles
                {defects.length > 0 && <span className="gv-sht-cnt">{defects.length}</span>}
              </button>
            )}
            {flightPlan && pole && (
              <button type="button" role="tab" aria-selected={tab === 'flight'} className={'gv-sht' + (tab === 'flight' ? ' on' : '')} onClick={() => setTab('flight')}>
                Flight Plan
              </button>
            )}
          </div>

          <div className="gv-sh-body">
            {tab === 'overview' && (
              <>
                <div
                  className="photo tall main"
                  onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
                  onTouchEnd={(e) => {
                    const x0 = touchX.current; touchX.current = null;
                    if (x0 == null) return;
                    const dx = e.changedTouches[0].clientX - x0;
                    if (Math.abs(dx) > 45) go(dx < 0 ? 1 : -1);
                  }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label="Open photo full screen"
                    className="mainlink"
                    onClick={() => setLbOpen(true)}
                    onKeyDown={(e) => { if (e.key === 'Enter') setLbOpen(true); }}
                  >
                    {thumb || full ? (
                      <>
                        {thumb && <img src={thumb} alt={photo.original_name ?? 'Inspection photo'} />}
                        {full && <img key={photo.id} src={full} alt="" aria-hidden className={'hi' + (fullOk === photo.id ? ' on' : '')} onLoad={() => setFullOk(photo.id)} />}
                        {labels && callouts.length > 0 && <Callouts key={photo.id} callouts={callouts} fit="cover" size="sm" level="short" maxTags={8} inset={n > 1 ? 52 : 8} />}
                      </>
                    ) : 'Loading photo…'}
                  </div>
                  {callouts.length > 0 && <LabelsToggle on={labels} set={setLabels} count={callouts.length} />}
                  {s !== 'none' && <span className="bad" style={{ background: SEV_COLOR[s] }}>{SEV_LABEL[s].toUpperCase()}</span>}
                  <span className="ptag" data-slot={slotOf(photo) ?? ''}>{slotText(slotOf(photo))}</span>
                  {n > 1 && (
                    <>
                      <button type="button" className="nav l" onClick={() => go(-1)} aria-label="Previous photo"><ChevronLeftIcon size={20} /></button>
                      <button type="button" className="nav r" onClick={() => go(1)} aria-label="Next photo"><ChevronRightIcon size={20} /></button>
                      <span className="pcnt tnum">{idx + 1} / {n}</span>
                    </>
                  )}
                </div>

                {n > 1 && (
                  <div className="strip" ref={stripRef} role="listbox" aria-label="Photos at this pole">
                    {list.map((p) => {
                      const u = urls[p.thumb_path ?? p.storage_path];
                      return (
                        <button
                          key={p.id}
                          type="button"
                          role="option"
                          aria-selected={p.id === photo.id}
                          className={'th' + (p.id === photo.id ? ' on' : '')}
                          onClick={() => onPick(p.id)}
                          title={(p.issue || NETA_PICK[p.severity]) + (isNadir(p) ? ' · nadir' : '')}
                        >
                          {u ? <img src={u} alt="" loading="lazy" /> : null}
                          {p.severity !== 'none' && <i className="sv" style={{ background: SEV_COLOR[p.severity] }} />}
                          {slotEm(slotOf(p))}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="issue" style={{ color: s === 'none' ? '#93c5fd' : SEV_COLOR[s], border: `1px solid ${SEV_COLOR[s]}80`, background: SEV_COLOR[s] + '1a' }}>
                  <span className="dot" style={{ background: SEV_COLOR[s], margin: 0 }} />
                  <span>{photo.issue ? `${photo.issue} — ${NETA_PICK[s]}` : NETA_PICK[s]}</span>
                </div>
                <div className="netadesc">{NETA_DESC[s]}</div>

                {callouts.some((c) => c.temp_f != null) && <NetaDeltaReadout tags={callouts} className="tnum" />}

                {defects.length > 0 && (
                  <div className={'inv-def-banner ' + (defects.some((d) => d.defect_severity === 'high') ? 'sev-high' : 'sev-medium')}>
                    <b><AlertTriangleIcon size={15} style={{ verticalAlign: '-2px', marginRight: 5 }} />{defects.length} Missing / Detached Part{defects.length === 1 ? '' : 's'}</b>
                    {defects.slice(0, 2).map((d) => (
                      <small key={d.id}><b>{d.value}</b> ({d.defect_condition ?? 'missing'}){d.note ? ' — ' + d.note : ''}</small>
                    ))}
                  </div>
                )}

                <div className="g2 tnum">
                  <div className="cell"><div className="l">Company</div><div className="v">{company}</div></div>
                  <div className="cell"><div className="l">Territory</div><div className="v">{photo.territory ?? '—'}</div></div>
                  <div className="cell"><div className="l">Circuit</div><div className="v">{photo.circuit ?? '—'}</div></div>
                  <div className="cell"><div className="l">GPS Coordinates</div><div className="v">{photo.has_gps ? `${photo.lat!.toFixed(5)}, ${photo.lng!.toFixed(5)}` : 'None'}</div></div>
                  <div className="cell"><div className="l">Captured</div><div className="v">{fmtTime(photo.taken_at)}</div></div>
                  <div className="cell"><div className="l">Pilot</div><div className="v">{pilot}</div></div>
                </div>

                <div className="btns">
                  {(full || thumb) && (
                    <button type="button" className="btn p" onClick={() => setLbOpen(true)}>
                      <MaximizeIcon size={16} /><span>Full photo</span>
                    </button>
                  )}
                  {photo.has_gps && (
                    <a
                      className="btn s"
                      style={{ textDecoration: 'none', color: 'inherit' }}
                      target="_blank"
                      rel="noreferrer"
                      href={`https://www.google.com/maps/search/?api=1&query=${pole && isNadir(pole.main) ? `${pole.lat},${pole.lng}` : `${photo.lat},${photo.lng}`}`}
                    >
                      <NavigationIcon size={15} /><span>Directions</span>
                    </a>
                  )}
                </div>

                {inventory && (
                  <button type="button" className={'invbtn ' + inventory.status} onClick={inventory.open}>
                    <span className="gv-inv-l">
                      <ClipboardListIcon size={18} />
                      <span>
                        <b>RUS Pole Inventory</b>
                        <small>{defects.length ? defects.length + ' missing/damaged · ' : ''}RUS units · wire type · splices</small>
                      </span>
                    </span>
                    <i>{inventory.label} ›</i>
                  </button>
                )}

                {invHint && (
                  <div className="invhint">
                    <div className="gv-invhint-txt">
                      <ClipboardListIcon size={16} />
                      <span>RUS Pole Inventory is available on this pole’s <b>0°</b> and <b>180°</b> photos.</span>
                    </div>
                    {invHint.target ? (
                      <button type="button" className="btn s" onClick={invHint.onGo}>
                        Jump to {SLOT_LABEL[slotOf(invHint.target) as Slot]} photo
                      </button>
                    ) : (
                      <span className="gv-muted">
                        {onSlot ? 'Tag a photo as 0° or 180° in the RUS & Angles tab to enable inventory.' : 'No photo at this pole is tagged 0° or 180° yet.'}
                      </span>
                    )}
                  </div>
                )}

                {report && pole && <PoleReportButton db={db} pole={pole} report={report} />}

                {flightPlan && pole && (
                  <button type="button" className="gv-fp-shortcut" onClick={() => setTab('flight')}>
                    <span className="gv-inv-l">
                      <PlaneIcon size={17} />
                      <span>
                        <b>DJI Pilot 2 Flight Plan (.kmz)</b>
                        <small>5-angle Matrice 4T automated route for this pole</small>
                      </span>
                    </span>
                    <ChevronRightIcon size={16} />
                  </button>
                )}

                {canEdit && !confirmDel && (
                  <div className="btns">
                    <button type="button" className="btn s" onClick={onEdit}><EditIcon size={15} /><span>Edit</span></button>
                    <button type="button" className="btn s danger" onClick={() => setConfirmDel(true)}><TrashIcon size={15} /><span>Delete</span></button>
                  </div>
                )}
                {canEdit && confirmDel && (
                  <div className="card" style={{ marginTop: 14, borderColor: 'rgba(239,68,68,.55)' }}>
                    <b>Delete this photo?</b>
                    <div className="sub">The photo and its thumbnail are removed permanently. This can't be undone.</div>
                    {delErr && <div className="aerr">{delErr}</div>}
                    <div className="btns" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn"
                        style={{ background: '#dc2626', color: '#fff' }}
                        disabled={deleting}
                        onClick={async () => {
                          setDeleting(true); setDelErr('');
                          try { await deletePhoto(photo); onDeleted(photo.id); } catch (e) { setDelErr((e as Error).message); } finally { setDeleting(false); }
                        }}
                      >
                        {deleting ? 'Deleting…' : 'Delete permanently'}
                      </button>
                      <button type="button" className="btn s" onClick={() => setConfirmDel(false)}>Cancel</button>
                    </div>
                  </div>
                )}
              </>
            )}

            {tab === 'rus' && (
              <div className="gv-tab-stack">
                {angles && (
                  <div className="angbox">
                    <div className="anghd">
                      <b>6-Angle Inspection Checklist</b>
                      <span className={angles.complete ? 'okc' : 'warnc'}>{angles.complete ? '✓ All 6 complete' : angles.done + ' of 6'}</span>
                    </div>
                    <AngleChecklist check={angles} />
                    {!angles.complete && (
                      <p className="angsub warnc">
                        Missing {missingText(angles)}
                        {angles.unknown ? ' · ' + angles.unknown + ' photo' + (angles.unknown > 1 ? 's' : '') + ' without angle set' : ''}
                      </p>
                    )}
                    {onSlot && !slotOpen && (
                      <button type="button" className="btn s angset" onClick={() => setSlotOpen(true)}>
                        <CompassIcon size={15} />
                        <span>Set angle for current photo</span>
                        <small>{slotText(slotOf(photo))}</small>
                      </button>
                    )}
                    {onSlot && slotOpen && (
                      <div className="angpick" role="group" aria-label="This photo is the">
                        <div className="lbl">Assign angle slot for current photo</div>
                        <div className="angbtns">
                          {SLOTS.map((sl) => (
                            <button key={sl} type="button" className={'tg' + (slotOf(photo) === sl ? ' on' : '')} disabled={slotBusy} onClick={() => saveSlot(sl)}>
                              {SLOT_LABEL[sl]}
                            </button>
                          ))}
                          <button type="button" className="tg" disabled={slotBusy} onClick={() => saveSlot(null)}>Unassigned</button>
                        </div>
                        {slotErr && <div className="aerr">{slotErr}</div>}
                        <button type="button" className="lnkbtn" onClick={() => setSlotOpen(false)}>Cancel</button>
                      </div>
                    )}
                  </div>
                )}

                {defects.length > 0 && (
                  <div className={'inv-def-banner ' + (defects.some((d) => d.defect_severity === 'high') ? 'sev-high' : 'sev-medium')}>
                    <b><AlertTriangleIcon size={15} style={{ verticalAlign: '-2px', marginRight: 5 }} />{defects.length} Missing / Detached Part{defects.length === 1 ? '' : 's'}</b>
                    {defects.map((d) => (
                      <small key={d.id}><b>{d.value}</b> ({d.defect_condition ?? 'missing'}){d.note ? ' — ' + d.note : ''}</small>
                    ))}
                  </div>
                )}

                {inventory && (
                  <button type="button" className={'invbtn ' + inventory.status} onClick={inventory.open}>
                    <span className="gv-inv-l">
                      <ClipboardListIcon size={18} />
                      <span>
                        <b>Open RUS Pole Inventory</b>
                        <small>Review USDA RUS assembly units, wire types, splices &amp; defects</small>
                      </span>
                    </span>
                    <i>{inventory.label} ›</i>
                  </button>
                )}

                {invHint && (
                  <div className="invhint">
                    <div className="gv-invhint-txt">
                      <ClipboardListIcon size={16} />
                      <span>RUS Pole Inventory is available strictly on this pole’s <b>0°</b> and <b>180°</b> photos.</span>
                    </div>
                    {invHint.target ? (
                      <button type="button" className="btn s" onClick={() => { invHint.onGo(); setTab('overview'); }}>
                        Switch to {SLOT_LABEL[slotOf(invHint.target) as Slot]} photo
                      </button>
                    ) : (
                      <span className="gv-muted">
                        {onSlot ? 'Assign a photo as 0° or 180° above to run RUS inventory.' : 'No photo at this pole is tagged 0° or 180° yet.'}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === 'flight' && flightPlan && pole && (
              <FlightPlanExport poles={[{ lat: flightPlan.lat, lng: flightPlan.lng }]} name={flightPlan.label} />
            )}
          </div>

          {lbOpen && (
            <PhotoLightbox
              url={full}
              thumb={thumb}
              title={slotText(slotOf(photo)) + (n > 1 ? ' · photo ' + (idx + 1) + ' of ' + n : '')}
              callouts={callouts}
              thermal={photo.is_thermal}
              onClose={() => setLbOpen(false)}
            />
          )}
        </>
      )}
    </aside>
  );
}

function slotText(s: Slot | null) {
  if (s === 'nadir') return 'Nadir · top-down';
  if (s === 'thermal') return 'Thermal IR';
  return s ? SLOT_LABEL[s] + ' side' : 'Side view · angle not set';
}
function slotEm(s: Slot | null) {
  if (!s) return null;
  return <em className={'sl s' + s}>{s === 'nadir' ? '⬇' : s === 'thermal' ? 'IR' : SLOT_LABEL[s]}</em>;
}
