import { SEV_COLOR } from '../lib/types';
import { NETA_ORDER, NETA_SHORT, NETA_WORD } from '../lib/neta';
import { BookIcon, ShieldIcon, ThermometerIcon } from './Icons';

interface Tier {
  key: 'high' | 'medium' | 'low' | 'none';
  code: string;
  similarC: string;
  similarF: string;
  ambientC: string;
  ambientF: string;
  action: string;
  guidance: string;
}

const TIERS: Tier[] = [
  {
    key: 'high',
    code: 'P1',
    similarC: '> 15 °C',
    similarF: '> 27 °F',
    ambientC: '> 40 °C',
    ambientF: '> 72 °F',
    action: 'Repair immediately',
    guidance: 'Major discrepancy indicating imminent component failure or severe electrical fault. Escalate to operations dispatch immediately.',
  },
  {
    key: 'medium',
    code: 'P2',
    similarC: '4 °C – 15 °C',
    similarF: '7 °F – 27 °F',
    ambientC: '11 °C – 40 °C',
    ambientF: '20 °F – 72 °F',
    action: 'Repair as time permits',
    guidance: 'Indicates probable deficiency. Schedule corrective maintenance and monitor load conditions until repaired.',
  },
  {
    key: 'low',
    code: 'P3',
    similarC: '1 °C – 3 °C',
    similarF: '2 °F – 5 °F',
    ambientC: '1 °C – 10 °C',
    ambientF: '2 °F – 18 °F',
    action: 'Warrants investigation',
    guidance: 'Possible deficiency detected. Verify connection integrity and re-inspect under representative load during next patrol.',
  },
  {
    key: 'none',
    code: 'P4',
    similarC: '< 1 °C',
    similarF: '< 2 °F',
    ambientC: '< 1 °C',
    ambientF: '< 2 °F',
    action: 'Routine monitoring',
    guidance: 'Normal operating thermal profile within baseline tolerances. Keep as historical reference for future trend comparisons.',
  },
];

export default function NetaReferenceView({ onBackToMap }: { onBackToMap: () => void }) {
  return (
    <div className="gv-page">
      <div className="gv-page-inner">
        <div className="gv-page-hd">
          <div>
            <div className="gv-eyebrow"><BookIcon size={14} /><span>Inspection Standard</span></div>
            <h1>ANSI/NETA MTS Table 100.18</h1>
            <p className="gv-lead">
              Thermographic survey priority criteria used across GridView inspection maps, pole findings, and live thermal ΔT readouts.
            </p>
          </div>
          <button type="button" className="gv-btn-secondary" onClick={onBackToMap}>Back to Map</button>
        </div>

        <div className="gv-neta-grid">
          {NETA_ORDER.map((sev) => {
            const t = TIERS.find((x) => x.key === sev)!;
            const c = SEV_COLOR[sev];
            return (
              <section key={sev} className="gv-card gv-neta-card" style={{ borderTopColor: c }}>
                <div className="gv-neta-top">
                  <span className="gv-sev-pill" style={{ background: c + '22', borderColor: c + '80', color: sev === 'none' ? '#93c5fd' : c }}>
                    <i className="gv-dot" style={{ background: c }} />
                    {NETA_SHORT[sev]}
                  </span>
                  <span className="gv-neta-action">{t.action}</span>
                </div>
                <h3>Priority {t.code} — {NETA_WORD[sev]} {sev === 'none' ? '/ Baseline' : 'Deficiency'}</h3>
                <p className="gv-muted">{t.guidance}</p>
                <div className="gv-neta-metrics tnum">
                  <div className="gv-nm">
                    <span>Similar Components ΔT</span>
                    <strong>{t.similarF} <small>({t.similarC})</small></strong>
                  </div>
                  <div className="gv-nm">
                    <span>Above Ambient ΔT</span>
                    <strong>{t.ambientF} <small>({t.ambientC})</small></strong>
                  </div>
                </div>
              </section>
            );
          })}
        </div>

        <div className="gv-card gv-neta-notes">
          <div className="gv-card-hd">
            <ThermometerIcon size={18} />
            <h2>How GridView Calculates Live Thermal ΔT</h2>
          </div>
          <ul className="gv-list">
            <li>
              <strong>Similar-Component Comparison:</strong> On radiometric thermal photos with two or more tagged parts of the same type (for example, Phase A, B, and C insulators or clamps), GridView automatically computes the live temperature spread (ΔT = T<sub>max</sub> − T<sub>min</sub>) and displays the corresponding NETA priority below the image.
            </li>
            <li>
              <strong>Read-Only Advisory Strip:</strong> Live thermal ΔT readouts never overwrite a pole’s assigned inspection priority automatically — final severity ratings remain under inspector control.
            </li>
            <li>
              <strong>Field Factors:</strong> Load current, wind speed, emissivity, and solar reflection can affect apparent temperature rise. Always consider field conditions when scheduling repairs.
            </li>
          </ul>
          <div className="gv-note-foot">
            <ShieldIcon size={15} />
            <span>Reference: ANSI/NETA Maintenance Testing Specifications (MTS), Table 100.18 — Thermographic Survey Suggested Actions Based on Temperature Rise.</span>
          </div>
        </div>
      </div>
    </div>
  );
}
