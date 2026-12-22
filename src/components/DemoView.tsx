import { useEffect, useState } from 'react';
import { demoClient } from '../lib/supabase';
import type { Company, Profile } from '../lib/types';
import { SEV_COLOR } from '../lib/types';
import { NETA_DESC, NETA_ORDER, NETA_SHORT } from '../lib/neta';
import { getSun, setSun } from '../lib/prefs';
import MapView from './MapView';
import NavDrawer, { TopHeader, type WorkspaceSection } from './NavDrawer';
import { LegalLinks } from './AuthScreens';
import { ShieldIcon } from './Icons';

// Read-only viewer identity for the shared map component (no edit/upload/admin paths are reachable).
const VIEWER: Profile = {
  id: 'demo-viewer', email: 'demo@gridviewuasservices.com', full_name: 'Demo viewer', phone: null,
  requested_role: 'customer', requested_company: null, role: 'customer', status: 'approved',
  company_id: null, reviewed_at: null, created_at: new Date(0).toISOString(),
};
const INTRO_KEY = 'gv_demo_intro_seen';

/** Public, no-login demo: anonymous client, Demo-company data only (enforced by RLS). */
export default function DemoView() {
  const db = demoClient();
  const [companies, setCompanies] = useState<Company[]>([]);
  const [intro, setIntro] = useState(() => !sessionStorage.getItem(INTRO_KEY));
  const [sun, setSunS] = useState(getSun());
  const [menuOpen, setMenuOpen] = useState(false);
  const [section, setSection] = useState<WorkspaceSection>('map');

  useEffect(() => {
    document.title = 'GridView Live Demo · Pole inspection map';
    db.from('companies').select('id,name').then(({ data }) =>
      setCompanies((data ?? []).map((c) => (c.name === 'Demo' ? { ...c, name: 'Sample utility (demo data)' } : c))));
  }, [db]);

  const closeIntro = () => { sessionStorage.setItem(INTRO_KEY, '1'); setIntro(false); };
  const toggleSun = () => { const next = !sun; setSun(next); setSunS(next); };

  return (
    <div className="app demo">
      <TopHeader
        section={section}
        onSelectSection={setSection}
        onOpenMenu={() => setMenuOpen(true)}
        sun={sun}
        onToggleSun={toggleSun}
        demo
      />
      <NavDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        section={section}
        onSelectSection={setSection}
        demo
      />
      <div className="view on">
        <MapView
          profile={VIEWER}
          companies={companies}
          db={db}
          demo
          section={section}
          onSelectSection={setSection}
        />
        {intro && (
          <div className="gv-modal-backdrop" role="dialog" aria-modal="true" aria-label="About this demo">
            <div className="gv-demo-modal">
              <div className="gv-dm-badge">
                <span className="livedot" />
                <span>Live Interactive Demo · Read-Only</span>
              </div>
              <h2>GridView UAS Inspection Platform</h2>
              <p>
                Explore real drone visual and radiometric thermal inspections of electric distribution poles. Tap any pole marker on the map — or open the <strong>Menu</strong> to browse the Pole Directory, Fleet Analytics, NETA Standards, and CSV Exports.
              </p>
              <div className="gv-dm-legend">
                {NETA_ORDER.map((k) => (
                  <span key={k} className="gv-dm-leg-item" title={NETA_DESC[k]}>
                    <i className="gv-dot" style={{ background: SEV_COLOR[k] }} />
                    <span>{NETA_SHORT[k]}</span>
                  </span>
                ))}
              </div>
              <button type="button" className="gv-btn-primary full" onClick={closeIntro}>
                Explore Inspection Map
              </button>
              <div className="gv-dm-foot">
                <span className="gv-dm-sec"><ShieldIcon size={13} /> Sample utility data only</span>
                <LegalLinks />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
