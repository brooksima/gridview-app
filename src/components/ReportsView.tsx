import { useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Company, Severity } from '../lib/types';
import { NETA_SHORT } from '../lib/neta';
import type { Pole } from '../lib/poles';
import { fmtTime } from '../lib/media';
import { loadRusUnits, matchInvPole, type InvAnchor, type InvItem, type InvPole } from '../lib/inventory';
import { buildFlagshipReport, openReportHtml } from '../lib/flagshipReport';
import { DownloadIcon, FileSpreadsheetIcon, PlaneIcon, CheckCircleIcon } from './Icons';

function csvEscape(v: string | number | null | undefined): string {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

type Scope = 'all' | 'flagged' | 'single';

export default function ReportsView({
  poles,
  companies,
  db,
  inv,
  staff = false,
  demo = false,
  onOpenInvExport,
  onBackToMap,
}: {
  poles: Pole[];
  companies: Company[];
  db: SupabaseClient;
  inv: { poles: InvPole[]; items: InvItem[]; anchors: InvAnchor[] };
  staff?: boolean;
  demo?: boolean;
  onOpenInvExport?: () => void;
  onBackToMap: () => void;
}) {
  const [doneMsg, setDoneMsg] = useState('');
  const [errMsg, setErrMsg] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [singleId, setSingleId] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const coName = (id: string) => companies.find((c) => c.id === id)?.name ?? '';

  const labelOf = (pl: Pole) => matchInvPole(inv.poles, pl)?.label || pl.id.slice(0, 8);
  const flagged = useMemo(() => poles.filter((p) => p.worst !== 'none'), [poles]);
  const sortedPoles = useMemo(() => [...poles].sort((a, b) => labelOf(a).localeCompare(labelOf(b), undefined, { numeric: true })), [poles, inv.poles]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = scope === 'all' ? poles : scope === 'flagged' ? flagged : poles.filter((p) => p.id === singleId);
  const scopeLabel = scope === 'all' ? 'All loaded poles' : scope === 'flagged' ? 'Flagged poles only (NETA P1–P3)' : 'Single pole' + (chosen[0] ? ' · ' + labelOf(chosen[0]) : '');

  const exportCsv = () => {
    const header = [
      'Pole ID', 'Company', 'Territory', 'Circuit', 'NETA Priority', 'Finding / Issue',
      'Photos', 'Thermal Photos', 'Latitude', 'Longitude', 'Latest Inspection',
    ];
    const rows = poles.map((pl) => {
      const main = pl.main;
      const thermalCount = pl.photos.filter((p) => p.is_thermal || p.angle_slot === 'thermal').length;
      const issues = [...new Set(pl.photos.map((p) => p.issue).filter(Boolean))].join('; ');
      const latest = pl.photos.reduce((best, p) => {
        const t = p.taken_at ?? p.created_at;
        return t > best ? t : best;
      }, '');
      return [
        pl.id.slice(0, 8),
        coName(pl.company_id),
        main.territory ?? '',
        main.circuit ?? '',
        NETA_SHORT[pl.worst],
        issues,
        pl.photos.length,
        thermalCount,
        pl.lat.toFixed(6),
        pl.lng.toFixed(6),
        latest ? fmtTime(latest) : '',
      ].map(csvEscape).join(',');
    });
    const csv = [header.join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gridview-poles-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDoneMsg(`Exported ${poles.length} pole${poles.length === 1 ? '' : 's'} to CSV.`);
  };

  const generate = async () => {
    if (!chosen.length || busy) return;
    setBusy(true); setErrMsg(''); setDoneMsg(''); setProgress('Preparing report…');
    // open the tab right away (inside the click) so phones don't block it as a pop-up
    let pre: Window | null = null;
    try { pre = window.open('', '_blank'); if (pre) pre.document.write('<!doctype html><title>Preparing report…</title><body style="font-family:Arial;background:#0d1b2a;color:#fff;padding:30px">Preparing your GridView report…</body>'); } catch { pre = null; }
    try {
      const units = await loadRusUnits(db).catch(() => []);
      const r = await buildFlagshipReport({ poles: chosen, companies, inv, db, demo, staff, scopeLabel, units, onProgress: setProgress });
      const how = openReportHtml(r.html, r.filename, pre);
      setDoneMsg(how === 'opened'
        ? `Report ready for ${r.poles} pole${r.poles === 1 ? '' : 's'}. Use “Print / Save as PDF” at the top of the report.`
        : `Pop-ups were blocked, so the report was downloaded as ${r.filename}. Open it, then use “Print / Save as PDF”.`);
    } catch (e) {
      try { pre?.close(); } catch { /* ignore */ }
      setErrMsg('Could not build the report: ' + ((e as Error).message || 'unknown error'));
    } finally { setBusy(false); setProgress(''); }
  };

  const totalPhotos = poles.reduce((s, p) => s + p.photos.length, 0);
  const issuePoles = flagged.length;
  const bySev = (s: Severity) => poles.filter((p) => p.worst === s).length;

  return (
    <div className="gv-page">
      <div className="gv-page-inner">
        <div className="gv-page-hd">
          <div>
            <div className="gv-eyebrow"><FileSpreadsheetIcon size={14} /><span>Deliverables</span></div>
            <h1>Reports &amp; Exports</h1>
            <p className="gv-lead">
              Build GridView inspection reports and export records from the currently loaded dataset (<strong className="tnum">{poles.length}</strong> poles, <strong className="tnum">{totalPhotos}</strong> photos).
            </p>
          </div>
          <button type="button" className="gv-btn-secondary" onClick={onBackToMap}>Back to Map</button>
        </div>

        {doneMsg && (
          <div className="gv-toast-ok" role="status">
            <CheckCircleIcon size={16} />
            <span>{doneMsg}</span>
          </div>
        )}
        {errMsg && <div className="gv-toast-ok" role="alert" style={{ background: 'rgba(239,68,68,.14)', borderColor: 'rgba(239,68,68,.4)', color: '#fca5a5' }}><span>{errMsg}</span></div>}

        <div className="gv-report-grid">
          <section className="gv-card gv-report-card gv-report-flagship">
            <div className="gv-rc-icon accent"><FileSpreadsheetIcon size={22} /></div>
            <h2>Electrical Thermography Inspection Report{demo ? ' (Demo)' : ''}</h2>
            <p className="gv-muted">
              GridView's flagship report layout: branded cover, executive summary with NETA P1–P4 counts, ANSI/NETA MTS Table 100.18 reference, summary table of poles, and a pole-by-pole sheet with side-by-side RGB + thermal photos, temperature tags, findings and RUS inventory. Opens in a new tab, ready to print or save as PDF.
            </p>
            <div className="gv-scope" role="radiogroup" aria-label="Which poles to include">
              {([['all', `All poles (${poles.length})`], ['flagged', `Flagged only · P1–P3 (${flagged.length})`], ['single', 'Single pole']] as [Scope, string][]).map(([k, t]) => (
                <button key={k} type="button" role="radio" aria-checked={scope === k} className={'gv-scope-btn' + (scope === k ? ' on' : '')} onClick={() => setScope(k)}>{t}</button>
              ))}
            </div>
            {scope === 'single' && (
              <select className="gv-scope-select" value={singleId} onChange={(e) => setSingleId(e.target.value)} aria-label="Choose a pole">
                <option value="">Choose a pole…</option>
                {sortedPoles.map((pl) => (
                  <option key={pl.id} value={pl.id}>{labelOf(pl)} · {[pl.main.territory, pl.main.circuit].filter(Boolean).join(' · ') || 'No territory'} · {NETA_SHORT[pl.worst]}</option>
                ))}
              </select>
            )}
            <div className="gv-rc-meta tnum">
              <span>{chosen.length} pole{chosen.length === 1 ? '' : 's'} in report</span>
              <span>·</span>
              <span>P1 {bySev('high')} · P2 {bySev('medium')} · P3 {bySev('low')} · P4 {bySev('none')} (all poles)</span>
            </div>
            <button type="button" className="gv-btn-primary" disabled={chosen.length === 0 || busy} onClick={generate}>
              <FileSpreadsheetIcon size={16} />
              <span>{busy ? (progress || 'Building report…') : 'Generate Flagship Report'}</span>
            </button>
          </section>

          <section className="gv-card gv-report-card">
            <div className="gv-rc-icon"><FileSpreadsheetIcon size={22} /></div>
            <h2>Inspection Summary (CSV)</h2>
            <p className="gv-muted">
              Spreadsheet-ready summary of every loaded pole including NETA P1–P4 priority, GPS coordinates, circuit, territory, photo counts, thermal coverage, and findings.
            </p>
            <div className="gv-rc-meta tnum">
              <span>{poles.length} poles</span>
              <span>·</span>
              <span>{issuePoles} with findings</span>
            </div>
            <button type="button" className="gv-btn-primary" disabled={poles.length === 0} onClick={exportCsv}>
              <DownloadIcon size={16} />
              <span>Download CSV Summary</span>
            </button>
          </section>

          {!demo && onOpenInvExport && (
            <section className="gv-card gv-report-card">
              <div className="gv-rc-icon accent"><FileSpreadsheetIcon size={22} /></div>
              <h2>RUS Pole Inventory Workbook (.xlsx)</h2>
              <p className="gv-muted">
                Export confirmed USDA RUS assembly units, wire types, splices, and missing/damaged hardware defects grouped by company, territory, and circuit.
              </p>
              <div className="gv-rc-meta">
                <span>Excel (.xlsx) · Multi-sheet</span>
              </div>
              <button type="button" className="gv-btn-secondary" onClick={onOpenInvExport}>
                <DownloadIcon size={16} />
                <span>Open RUS Inventory Export</span>
              </button>
            </section>
          )}

          <section className="gv-card gv-report-card">
            <div className="gv-rc-icon"><PlaneIcon size={22} /></div>
            <h2>DJI Pilot 2 Flight Route (.kmz)</h2>
            <p className="gv-muted">
              Generate a 5-angle Matrice 4T automated inspection flight plan (.kmz) for any individual pole directly inside its Pole Detail panel under the <strong>Flight Plan</strong> tab.
            </p>
            <div className="gv-rc-meta">
              <span>Single-pole export · Matrice 4T</span>
            </div>
            <button type="button" className="gv-btn-secondary" onClick={onBackToMap}>
              <span>Select a Pole on Map</span>
            </button>
          </section>
        </div>
      </div>
    </div>
  );
}
