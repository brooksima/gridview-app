import { useMemo } from 'react';
import type { Photo, Severity } from '../lib/types';
import { SEV_COLOR, SEV_RANK } from '../lib/types';
import { NETA_ORDER, NETA_SHORT, thermalDelta, type SimilarGroup } from '../lib/neta';
import type { Pole } from '../lib/poles';
import type { InvAnchor, InvItem, InvPole } from '../lib/inventory';
import { AlertTriangleIcon, CameraIcon, ChartIcon, ChevronRightIcon, ThermometerIcon } from './Icons';

export default function FleetAnalyticsView({
  poles,
  photos,
  inv,
  invOf,
  loading,
  onSelectPole,
  onOpenDirectory,
}: {
  poles: Pole[];
  photos: Photo[];
  inv: { poles: InvPole[]; items: InvItem[]; anchors: InvAnchor[] };
  invOf: Map<string, InvPole>;
  loading: boolean;
  onSelectPole: (pole: Pole) => void;
  onOpenDirectory: () => void;
}) {
  const stats = useMemo(() => {
    const bySev: Record<Severity, number> = { high: 0, medium: 0, low: 0, none: 0 };
    poles.forEach((p) => { bySev[p.worst]++; });
    const actionable = bySev.high + bySev.medium + bySev.low;
    const thermalPhotos = photos.filter((p) => p.is_thermal || p.angle_slot === 'thermal').length;
    const polesWithThermal = poles.filter((pl) => pl.photos.some((p) => p.is_thermal || p.angle_slot === 'thermal')).length;
    const rusConfirmed = [...invOf.values()].filter((ip) => ip.status === 'confirmed').length;
    const rusTotal = [...invOf.values()].filter((ip) => ip.status !== 'draft').length;
    const noGps = photos.filter((p) => !p.has_gps).length;
    return { bySev, actionable, thermalPhotos, polesWithThermal, rusConfirmed, rusTotal, noGps };
  }, [poles, photos, invOf]);

  const circuits = useMemo(() => {
    const map = new Map<string, { name: string; territory: string; poles: number; issues: number; worst: Severity; sample: Pole }>();
    for (const pl of poles) {
      const name = pl.main.circuit || pl.main.territory || 'Untagged Circuit';
      const territory = pl.main.territory || '—';
      const cur = map.get(name);
      if (!cur) {
        map.set(name, { name, territory, poles: 1, issues: pl.worst === 'none' ? 0 : 1, worst: pl.worst, sample: pl });
      } else {
        cur.poles++;
        if (pl.worst !== 'none') cur.issues++;
        if (SEV_RANK[pl.worst] > SEV_RANK[cur.worst]) {
          cur.worst = pl.worst;
          cur.sample = pl;
        }
      }
    }
    return [...map.values()].sort((a, b) => SEV_RANK[b.worst] - SEV_RANK[a.worst] || b.poles - a.poles);
  }, [poles]);

  // Real live thermal ΔT highlights from actual saved thermal temperature tags
  const thermalHighlights = useMemo(() => {
    const itemById = new Map(inv.items.map((i) => [i.id, i]));
    const anchorsByPhoto = new Map<string, InvAnchor[]>();
    for (const a of inv.anchors) {
      if (a.status === 'rejected' || a.temp_f == null) continue;
      const it = itemById.get(a.item_id);
      if (!it || it.status === 'rejected') continue;
      (anchorsByPhoto.get(a.photo_id) ?? anchorsByPhoto.set(a.photo_id, []).get(a.photo_id)!).push(a);
    }

    const out: { pole: Pole; photoId: string; worst: SimilarGroup; maxF: number | null }[] = [];
    for (const pl of poles) {
      let best: { photoId: string; worst: SimilarGroup; maxF: number | null } | null = null;
      for (const ph of pl.photos) {
        if (!ph.is_thermal && ph.angle_slot !== 'thermal') continue;
        const ans = anchorsByPhoto.get(ph.id);
        if (!ans?.length) continue;
        const d = thermalDelta(ans.map((a) => ({ component: a.component, temp_f: a.temp_f })));
        if (d.worst && (!best || d.worst.deltaF > best.worst.deltaF)) {
          best = { photoId: ph.id, worst: d.worst, maxF: d.maxF };
        }
      }
      if (best) out.push({ pole: pl, ...best });
    }
    return out.sort((a, b) => b.worst.deltaF - a.worst.deltaF).slice(0, 6);
  }, [poles, inv.items, inv.anchors]);

  const total = poles.length || 1;

  return (
    <div className="gv-page">
      <div className="gv-page-inner wide">
        <div className="gv-page-hd">
          <div>
            <div className="gv-eyebrow"><ChartIcon size={14} /><span>Fleet Overview</span></div>
            <h1>Fleet Summary &amp; Analytics</h1>
            <p className="gv-lead">
              Live metrics computed directly from your loaded inspection dataset.
            </p>
          </div>
          <button type="button" className="gv-btn-secondary" onClick={onOpenDirectory}>Open Pole Directory</button>
        </div>

        {loading ? (
          <div className="gv-empty">Calculating fleet metrics…</div>
        ) : (
          <>
            <div className="gv-kpi-grid tnum">
              <div className="gv-kpi">
                <span className="gv-kpi-lbl">Inspected Poles</span>
                <strong className="gv-kpi-val">{poles.length}</strong>
                <small>{photos.length} total inspection photo{photos.length === 1 ? '' : 's'}</small>
              </div>
              <div className="gv-kpi">
                <span className="gv-kpi-lbl">P1 Major Priority</span>
                <strong className="gv-kpi-val" style={{ color: stats.bySev.high > 0 ? SEV_COLOR.high : undefined }}>{stats.bySev.high}</strong>
                <small>Immediate repair required</small>
              </div>
              <div className="gv-kpi">
                <span className="gv-kpi-lbl">Actionable Findings</span>
                <strong className="gv-kpi-val" style={{ color: stats.actionable > 0 ? SEV_COLOR.medium : undefined }}>{stats.actionable}</strong>
                <small>P1–P3 poles ({Math.round((stats.actionable / total) * 100)}% of fleet)</small>
              </div>
              <div className="gv-kpi">
                <span className="gv-kpi-lbl">Thermal Coverage</span>
                <strong className="gv-kpi-val">{stats.polesWithThermal}</strong>
                <small>{stats.thermalPhotos} IR photo{stats.thermalPhotos === 1 ? '' : 's'} captured</small>
              </div>
              <div className="gv-kpi">
                <span className="gv-kpi-lbl">RUS Pole Inventory</span>
                <strong className="gv-kpi-val">{stats.rusTotal}</strong>
                <small>{stats.rusConfirmed} confirmed · {Math.max(0, stats.rusTotal - stats.rusConfirmed)} in review</small>
              </div>
              <div className="gv-kpi">
                <span className="gv-kpi-lbl">Baseline (P4 Normal)</span>
                <strong className="gv-kpi-val" style={{ color: '#38bdf8' }}>{stats.bySev.none}</strong>
                <small>{stats.noGps > 0 ? `${stats.noGps} photo${stats.noGps === 1 ? '' : 's'} missing GPS` : '100% GPS geocoded'}</small>
              </div>
            </div>

            <div className="gv-ana-cols">
              <section className="gv-card">
                <div className="gv-card-hd">
                  <AlertTriangleIcon size={17} />
                  <h2>NETA P1–P4 Severity Breakdown</h2>
                </div>
                <div className="gv-bars tnum">
                  {NETA_ORDER.map((sev) => {
                    const count = stats.bySev[sev];
                    const pct = poles.length ? Math.round((count / poles.length) * 100) : 0;
                    const c = SEV_COLOR[sev];
                    return (
                      <div key={sev} className="gv-bar-row">
                        <div className="gv-bar-top">
                          <span className="gv-bar-lbl">
                            <i className="gv-dot" style={{ background: c }} />
                            {NETA_SHORT[sev]}
                          </span>
                          <span className="gv-bar-num">
                            <strong>{count}</strong> <small>({pct}%)</small>
                          </span>
                        </div>
                        <div className="gv-bar-track">
                          <div className="gv-bar-fill" style={{ width: `${pct}%`, background: c }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="gv-card">
                <div className="gv-card-hd">
                  <ThermometerIcon size={17} />
                  <h2>Measured Thermal ΔT Highlights</h2>
                </div>
                {thermalHighlights.length === 0 ? (
                  <p className="gv-muted" style={{ marginTop: 8 }}>
                    No similar-component thermal ΔT pairs are tagged in the currently loaded poles yet.
                  </p>
                ) : (
                  <div className="gv-th-list">
                    {thermalHighlights.map(({ pole, worst, maxF }) => {
                      const c = SEV_COLOR[worst.severity];
                      const label = [pole.main.circuit, pole.main.territory].filter(Boolean).join(' · ') || `Pole ${pole.id.slice(0, 8)}`;
                      return (
                        <button key={pole.id} type="button" className="gv-th-item" onClick={() => onSelectPole(pole)}>
                          <div>
                            <strong>{label}</strong>
                            <small>{worst.label} · {worst.count} tagged{maxF != null ? ` · Max ${maxF.toFixed(1)} °F` : ''}</small>
                          </div>
                          <div className="gv-th-right tnum">
                            <span className="gv-sev-pill sm" style={{ background: c + '22', borderColor: c + '80', color: worst.severity === 'none' ? '#93c5fd' : c }}>
                              ΔT {worst.deltaF.toFixed(1)} °F ({NETA_SHORT[worst.severity].split(' ')[0]})
                            </span>
                            <ChevronRightIcon size={15} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            <section className="gv-card" style={{ marginTop: 18 }}>
              <div className="gv-card-hd">
                <CameraIcon size={17} />
                <h2>Coverage by Circuit &amp; Territory</h2>
              </div>
              {circuits.length === 0 ? (
                <p className="gv-muted">No circuits loaded.</p>
              ) : (
                <div className="gv-circuit-list tnum">
                  {circuits.map((c) => {
                    const col = SEV_COLOR[c.worst];
                    return (
                      <button key={c.name} type="button" className="gv-cir-row" onClick={() => onSelectPole(c.sample)}>
                        <div className="gv-cir-name">
                          <strong>{c.name}</strong>
                          <small>{c.territory}</small>
                        </div>
                        <div className="gv-cir-meta">
                          <span><strong>{c.poles}</strong> pole{c.poles === 1 ? '' : 's'}</span>
                          <span><strong>{c.issues}</strong> finding{c.issues === 1 ? '' : 's'}</span>
                          <span className="gv-sev-pill sm" style={{ background: col + '22', borderColor: col + '80', color: c.worst === 'none' ? '#93c5fd' : col }}>
                            {NETA_SHORT[c.worst]}
                          </span>
                          <ChevronRightIcon size={15} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
