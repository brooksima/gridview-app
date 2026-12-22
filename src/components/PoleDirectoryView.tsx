import { useMemo, useState } from 'react';
import type { Company, Severity } from '../lib/types';
import { SEV_COLOR, SEV_RANK } from '../lib/types';
import { NETA_ORDER, NETA_SHORT } from '../lib/neta';
import type { Pole } from '../lib/poles';
import type { InvPole } from '../lib/inventory';
import { fmtTime } from '../lib/media';
import {
  CameraIcon, ChevronRightIcon, CrosshairIcon, ListIcon, SearchIcon, ThermometerIcon, CheckCircleIcon,
} from './Icons';

type SortKey = 'severity' | 'recent' | 'photos' | 'circuit';

export default function PoleDirectoryView({
  poles,
  companies,
  invOf,
  loading,
  onSelectPole,
  onLocatePole,
}: {
  poles: Pole[];
  companies: Company[];
  invOf: Map<string, InvPole>;
  loading: boolean;
  onSelectPole: (pole: Pole) => void;
  onLocatePole: (pole: Pole) => void;
}) {
  const [query, setQuery] = useState('');
  const [sevFilter, setSevFilter] = useState<Severity | ''>('');
  const [sortBy, setSortBy] = useState<SortKey>('severity');

  const coName = (id: string) => companies.find((c) => c.id === id)?.name ?? '—';

  const latestOf = (pl: Pole) =>
    pl.photos.reduce((best, p) => {
      const t = p.taken_at ?? p.created_at;
      return t > best ? t : best;
    }, '');

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = poles.filter((pl) => {
      if (sevFilter && pl.worst !== sevFilter) return false;
      if (!q) return true;
      const hay = [
        pl.id.slice(0, 8),
        (companies.find((c) => c.id === pl.company_id)?.name ?? ''),
        ...pl.photos.map((p) => `${p.circuit ?? ''} ${p.territory ?? ''} ${p.issue ?? ''}`),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'severity') {
        const diff = SEV_RANK[b.worst] - SEV_RANK[a.worst];
        if (diff !== 0) return diff;
        return latestOf(b).localeCompare(latestOf(a));
      }
      if (sortBy === 'recent') return latestOf(b).localeCompare(latestOf(a));
      if (sortBy === 'photos') return b.photos.length - a.photos.length;
      const ca = (a.main.circuit ?? a.main.territory ?? '').toLowerCase();
      const cb = (b.main.circuit ?? b.main.territory ?? '').toLowerCase();
      return ca.localeCompare(cb, undefined, { numeric: true });
    });
  }, [poles, query, sevFilter, sortBy, companies]);

  const counts = useMemo(() => {
    const c: Record<Severity, number> = { high: 0, medium: 0, low: 0, none: 0 };
    poles.forEach((p) => { c[p.worst]++; });
    return c;
  }, [poles]);

  return (
    <div className="gv-page">
      <div className="gv-page-inner wide">
        <div className="gv-page-hd">
          <div>
            <div className="gv-eyebrow"><ListIcon size={14} /><span>Asset Directory</span></div>
            <h1>Pole Directory</h1>
            <p className="gv-lead">
              Showing <strong className="tnum">{rows.length}</strong> of <strong className="tnum">{poles.length}</strong> inspected distribution pole{poles.length === 1 ? '' : 's'}.
            </p>
          </div>
        </div>

        <div className="gv-dir-bar">
          <div className="gv-search-box">
            <SearchIcon size={16} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search circuit, territory, finding, or pole ID…"
              aria-label="Search poles"
            />
            {query && (
              <button type="button" className="gv-clear-btn" onClick={() => setQuery('')} aria-label="Clear search">✕</button>
            )}
          </div>

          <div className="gv-dir-controls">
            <div className="gv-pill-row" role="group" aria-label="Filter by NETA priority">
              <button type="button" className={'gv-pill' + (sevFilter === '' ? ' on' : '')} onClick={() => setSevFilter('')}>
                All <span className="tnum">{poles.length}</span>
              </button>
              {NETA_ORDER.map((sev) => (
                <button
                  key={sev}
                  type="button"
                  className={'gv-pill' + (sevFilter === sev ? ' on' : '')}
                  onClick={() => setSevFilter(sevFilter === sev ? '' : sev)}
                >
                  <i className="gv-dot" style={{ background: SEV_COLOR[sev] }} />
                  <span>{NETA_SHORT[sev].split(' ')[0]}</span>
                  <span className="tnum">{counts[sev]}</span>
                </button>
              ))}
            </div>

            <label className="gv-sort-wrap">
              <span>Sort</span>
              <select value={sortBy} onChange={(e) => setSortBy(e.target.value as SortKey)} aria-label="Sort poles">
                <option value="severity">NETA Priority</option>
                <option value="recent">Most Recent</option>
                <option value="photos">Photo Count</option>
                <option value="circuit">Circuit / Territory</option>
              </select>
            </label>
          </div>
        </div>

        {loading ? (
          <div className="gv-empty">Loading inspected poles…</div>
        ) : rows.length === 0 ? (
          <div className="gv-empty">No poles match your current filter.</div>
        ) : (
          <>
            {/* Desktop Data Table */}
            <div className="gv-table-wrap">
              <table className="gv-table">
                <thead>
                  <tr>
                    <th>Pole / Location</th>
                    <th>NETA Priority</th>
                    <th>Finding</th>
                    <th>Media</th>
                    <th>GPS Coordinates</th>
                    <th>Captured</th>
                    <th className="ar">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((pl) => {
                    const inv = invOf.get(pl.id);
                    const hasThermal = pl.photos.some((p) => p.is_thermal || p.angle_slot === 'thermal');
                    const issue = pl.photos.find((p) => p.issue)?.issue ?? null;
                    const c = SEV_COLOR[pl.worst];
                    const title = [pl.main.circuit, pl.main.territory].filter(Boolean).join(' · ') || `Pole ${pl.id.slice(0, 8)}`;
                    return (
                      <tr key={pl.id} onClick={() => onSelectPole(pl)} className="gv-tr-click">
                        <td>
                          <div className="gv-cell-main">
                            <strong>{title}</strong>
                            <small>{coName(pl.company_id)} · <span className="tnum">ID {pl.id.slice(0, 8)}</span></small>
                          </div>
                        </td>
                        <td>
                          <span className="gv-sev-pill sm" style={{ background: c + '22', borderColor: c + '80', color: pl.worst === 'none' ? '#93c5fd' : c }}>
                            <i className="gv-dot" style={{ background: c }} />
                            {NETA_SHORT[pl.worst]}
                          </span>
                        </td>
                        <td className="gv-cell-issue">{issue || <span className="gv-muted">No anomaly noted</span>}</td>
                        <td>
                          <div className="gv-media-tags tnum">
                            <span className="gv-mtag"><CameraIcon size={13} />{pl.photos.length}</span>
                            {hasThermal && <span className="gv-mtag ir"><ThermometerIcon size={13} />IR</span>}
                            {inv && inv.status !== 'draft' && (
                              <span className={'gv-mtag ' + (inv.status === 'confirmed' ? 'ok' : 'sug')}>
                                <CheckCircleIcon size={13} />RUS
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="tnum gv-muted">{pl.lat.toFixed(5)}, {pl.lng.toFixed(5)}</td>
                        <td className="tnum gv-muted">{fmtTime(latestOf(pl))}</td>
                        <td className="ar" onClick={(e) => e.stopPropagation()}>
                          <div className="gv-row-acts">
                            <button type="button" className="gv-row-btn" onClick={() => onLocatePole(pl)} title="Locate on map">
                              <CrosshairIcon size={14} /><span>Map</span>
                            </button>
                            <button type="button" className="gv-row-btn pri" onClick={() => onSelectPole(pl)}>
                              <span>Inspect</span><ChevronRightIcon size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="gv-card-list">
              {rows.map((pl) => {
                const inv = invOf.get(pl.id);
                const hasThermal = pl.photos.some((p) => p.is_thermal || p.angle_slot === 'thermal');
                const issue = pl.photos.find((p) => p.issue)?.issue ?? null;
                const c = SEV_COLOR[pl.worst];
                const title = [pl.main.circuit, pl.main.territory].filter(Boolean).join(' · ') || `Pole ${pl.id.slice(0, 8)}`;
                return (
                  <div key={pl.id} className="gv-pole-card">
                    <div className="gv-pc-top">
                      <div>
                        <strong>{title}</strong>
                        <small>{coName(pl.company_id)} · <span className="tnum">{pl.lat.toFixed(4)}, {pl.lng.toFixed(4)}</span></small>
                      </div>
                      <span className="gv-sev-pill sm" style={{ background: c + '22', borderColor: c + '80', color: pl.worst === 'none' ? '#93c5fd' : c }}>
                        <i className="gv-dot" style={{ background: c }} />
                        {NETA_SHORT[pl.worst]}
                      </span>
                    </div>
                    {issue && <div className="gv-pc-issue">{issue}</div>}
                    <div className="gv-pc-ft">
                      <div className="gv-media-tags tnum">
                        <span className="gv-mtag"><CameraIcon size={13} />{pl.photos.length}</span>
                        {hasThermal && <span className="gv-mtag ir"><ThermometerIcon size={13} />IR</span>}
                        {inv && inv.status !== 'draft' && <span className={'gv-mtag ' + (inv.status === 'confirmed' ? 'ok' : 'sug')}>RUS</span>}
                      </div>
                      <div className="gv-row-acts">
                        <button type="button" className="gv-row-btn" onClick={() => onLocatePole(pl)}>
                          <CrosshairIcon size={14} /><span>Map</span>
                        </button>
                        <button type="button" className="gv-row-btn pri" onClick={() => onSelectPole(pl)}>
                          <span>Inspect</span><ChevronRightIcon size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
