import { useState } from 'react';
import type { Company } from '../lib/types';
import { NETA_SHORT } from '../lib/neta';
import type { Pole } from '../lib/poles';
import { fmtTime } from '../lib/media';
import { DownloadIcon, FileSpreadsheetIcon, PlaneIcon, CheckCircleIcon } from './Icons';

function csvEscape(v: string | number | null | undefined): string {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export default function ReportsView({
  poles,
  companies,
  demo = false,
  onOpenInvExport,
  onBackToMap,
}: {
  poles: Pole[];
  companies: Company[];
  demo?: boolean;
  onOpenInvExport?: () => void;
  onBackToMap: () => void;
}) {
  const [doneMsg, setDoneMsg] = useState('');
  const coName = (id: string) => companies.find((c) => c.id === id)?.name ?? '';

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

  const totalPhotos = poles.reduce((s, p) => s + p.photos.length, 0);
  const issuePoles = poles.filter((p) => p.worst !== 'none').length;

  return (
    <div className="gv-page">
      <div className="gv-page-inner">
        <div className="gv-page-hd">
          <div>
            <div className="gv-eyebrow"><FileSpreadsheetIcon size={14} /><span>Deliverables</span></div>
            <h1>Reports &amp; Exports</h1>
            <p className="gv-lead">
              Export structured inspection records from the currently loaded dataset (<strong className="tnum">{poles.length}</strong> poles, <strong className="tnum">{totalPhotos}</strong> photos).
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

        <div className="gv-report-grid">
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
