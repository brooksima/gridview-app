import { useEffect } from 'react';
import { BASE, LOGO, WEBSITE_URL } from '../lib/base';
import type { Profile } from '../lib/types';
import {
  BookIcon, ChartIcon, CloseIcon, ExternalLinkIcon, FileSpreadsheetIcon,
  FolderIcon, ListIcon, LogInIcon, LogOutIcon, MapIcon, MenuIcon, MoonIcon,
  SettingsIcon, SparklesIcon, SunIcon, UploadIcon, UsersIcon,
} from './Icons';

export type WorkspaceSection = 'map' | 'directory' | 'analytics' | 'neta' | 'reports' | 'upload';

export const SECTION_LABEL: Record<WorkspaceSection, string> = {
  map: 'Inspection Map',
  directory: 'Pole Directory',
  analytics: 'Fleet Analytics',
  neta: 'NETA Standards',
  reports: 'Reports & Exports',
  upload: 'Upload Inspections',
};

export function TopHeader({
  section,
  onSelectSection,
  onOpenMenu,
  sun,
  onToggleSun,
  demo = false,
  profile,
  companyName,
  pendingCount = 0,
  onOpenAccount,
}: {
  section: WorkspaceSection;
  onSelectSection: (s: WorkspaceSection) => void;
  onOpenMenu: () => void;
  sun: boolean;
  onToggleSun: () => void;
  demo?: boolean;
  profile?: Profile;
  companyName?: string;
  pendingCount?: number;
  onOpenAccount?: () => void;
}) {
  const initials = profile
    ? (profile.full_name || profile.email).split(/\s+/).map((s) => s[0]).slice(0, 2).join('').toUpperCase()
    : '';
  const staff = !demo && profile && profile.role !== 'customer';

  return (
    <header className="gv-hdr">
      <div className="gv-hdr-l">
        <button
          type="button"
          className="gv-menu-btn"
          onClick={onOpenMenu}
          aria-label="Open navigation menu"
        >
          <MenuIcon size={20} />
          <span className="gv-menu-lbl">Menu</span>
          {pendingCount > 0 && <span className="gv-badge-dot" aria-label={`${pendingCount} pending requests`} />}
        </button>

        <button
          type="button"
          className="gv-brand"
          onClick={() => onSelectSection('map')}
          title="GridView UAS Services — Inspection Map"
        >
          <span className="gv-brand-mark"><img src={LOGO} alt="GridView" /></span>
          <span className="gv-brand-txt">
            <strong>GridView</strong>
            <small>{demo ? 'Live Demo · Read-Only' : (companyName || SECTION_LABEL[section])}</small>
          </span>
        </button>
      </div>

      <nav className="gv-top-nav" aria-label="Primary views">
        <button type="button" className={'gv-tn' + (section === 'map' ? ' on' : '')} onClick={() => onSelectSection('map')}>
          <MapIcon size={15} /><span>Map</span>
        </button>
        <button type="button" className={'gv-tn' + (section === 'directory' ? ' on' : '')} onClick={() => onSelectSection('directory')}>
          <ListIcon size={15} /><span>Poles</span>
        </button>
        <button type="button" className={'gv-tn' + (section === 'analytics' ? ' on' : '')} onClick={() => onSelectSection('analytics')}>
          <ChartIcon size={15} /><span>Analytics</span>
        </button>
        <button type="button" className={'gv-tn' + (section === 'neta' ? ' on' : '')} onClick={() => onSelectSection('neta')}>
          <BookIcon size={15} /><span>NETA</span>
        </button>
        {staff && (
          <button type="button" className={'gv-tn' + (section === 'upload' ? ' on' : '')} onClick={() => onSelectSection('upload')}>
            <UploadIcon size={15} /><span>Upload</span>
          </button>
        )}
      </nav>

      <div className="gv-hdr-r">
        {demo && (
          <span className="gv-demo-pill" role="status">
            <span className="livedot" />
            <span>Demo</span>
          </span>
        )}
        <button
          type="button"
          className="gv-icon-btn"
          aria-pressed={sun}
          aria-label={sun ? 'Switch to dark mode' : 'Switch to bright sun mode'}
          title={sun ? 'Dark slate mode' : 'Bright sun mode (field visibility)'}
          onClick={onToggleSun}
        >
          {sun ? <MoonIcon size={17} /> : <SunIcon size={17} />}
        </button>
        {demo ? (
          <a className="gv-signin-btn" href={BASE}>
            <LogInIcon size={15} />
            <span>Sign in</span>
          </a>
        ) : profile ? (
          <button
            type="button"
            className="gv-av-btn"
            onClick={onOpenAccount ?? onOpenMenu}
            aria-label="Account & settings"
            title={`${profile.full_name || profile.email} (${profile.role})`}
          >
            <span className="gv-av-role">{profile.role}</span>
            <span className="gv-av-circle">{initials}</span>
          </button>
        ) : null}
      </div>
    </header>
  );
}

export default function NavDrawer({
  open,
  onClose,
  section,
  onSelectSection,
  demo = false,
  profile,
  companyName,
  pendingCount = 0,
  onOpenRequests,
  onOpenBulkUploads,
  onOpenInvExport,
  onOpenAiSettings,
  onOpenAccount,
  onSignOut,
}: {
  open: boolean;
  onClose: () => void;
  section: WorkspaceSection;
  onSelectSection: (s: WorkspaceSection) => void;
  demo?: boolean;
  profile?: Profile;
  companyName?: string;
  pendingCount?: number;
  onOpenRequests?: () => void;
  onOpenBulkUploads?: () => void;
  onOpenInvExport?: () => void;
  onOpenAiSettings?: () => void;
  onOpenAccount?: () => void;
  onSignOut?: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const staff = !demo && profile && profile.role !== 'customer';
  const owner = !demo && profile?.role === 'owner';

  const pick = (s: WorkspaceSection) => {
    onSelectSection(s);
    onClose();
  };

  return (
    <>
      <div
        className={'gv-drawer-backdrop' + (open ? ' on' : '')}
        onClick={onClose}
        aria-hidden={!open}
      />
      <aside
        className={'gv-drawer' + (open ? ' on' : '')}
        role="dialog"
        aria-modal={open}
        aria-label="GridView navigation menu"
        aria-hidden={!open}
      >
        <div className="gv-drawer-hd">
          <div className="gv-drawer-brand">
            <span className="gv-brand-mark sm"><img src={LOGO} alt="GridView" /></span>
            <div>
              <strong>GridView UAS</strong>
              <small>Distribution Inspection Portal</small>
            </div>
          </div>
          <button type="button" className="gv-icon-btn" onClick={onClose} aria-label="Close menu">
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="gv-drawer-body">
          <div className="gv-nav-group">
            <div className="gv-nav-lbl">Inspection Workspace</div>
            <button type="button" className={'gv-nav-item' + (section === 'map' ? ' on' : '')} onClick={() => pick('map')}>
              <MapIcon size={18} />
              <span>Inspection Map</span>
            </button>
            <button type="button" className={'gv-nav-item' + (section === 'directory' ? ' on' : '')} onClick={() => pick('directory')}>
              <ListIcon size={18} />
              <span>Pole Directory</span>
            </button>
            <button type="button" className={'gv-nav-item' + (section === 'analytics' ? ' on' : '')} onClick={() => pick('analytics')}>
              <ChartIcon size={18} />
              <span>Fleet Summary &amp; Analytics</span>
            </button>
            <button type="button" className={'gv-nav-item' + (section === 'neta' ? ' on' : '')} onClick={() => pick('neta')}>
              <BookIcon size={18} />
              <span>NETA Standards Reference</span>
            </button>
            <button type="button" className={'gv-nav-item' + (section === 'reports' ? ' on' : '')} onClick={() => pick('reports')}>
              <FileSpreadsheetIcon size={18} />
              <span>Reports &amp; Exports</span>
            </button>
          </div>

          {staff && (
            <div className="gv-nav-group">
              <div className="gv-nav-lbl">Field Operations</div>
              <button type="button" className={'gv-nav-item' + (section === 'upload' ? ' on' : '')} onClick={() => pick('upload')}>
                <UploadIcon size={18} />
                <span>Upload / Add Inspection</span>
              </button>
              {onOpenBulkUploads && (
                <button type="button" className="gv-nav-item" onClick={() => { onClose(); onOpenBulkUploads(); }}>
                  <FolderIcon size={18} />
                  <span>{owner ? 'All Uploads (Bulk Edit)' : 'My Uploads (Bulk Edit)'}</span>
                </button>
              )}
              {onOpenInvExport && (
                <button type="button" className="gv-nav-item" onClick={() => { onClose(); onOpenInvExport(); }}>
                  <FileSpreadsheetIcon size={18} />
                  <span>RUS Inventory Export (.xlsx)</span>
                </button>
              )}
            </div>
          )}

          {!staff && !demo && onOpenInvExport && (
            <div className="gv-nav-group">
              <div className="gv-nav-lbl">Deliverables</div>
              <button type="button" className="gv-nav-item" onClick={() => { onClose(); onOpenInvExport(); }}>
                <FileSpreadsheetIcon size={18} />
                <span>RUS Inventory Export (.xlsx)</span>
              </button>
            </div>
          )}

          {owner && (
            <div className="gv-nav-group">
              <div className="gv-nav-lbl">Administration</div>
              {onOpenRequests && (
                <button type="button" className="gv-nav-item" onClick={() => { onClose(); onOpenRequests(); }}>
                  <UsersIcon size={18} />
                  <span>Access Requests</span>
                  {pendingCount > 0 && <span className="gv-nav-cnt">{pendingCount}</span>}
                </button>
              )}
              {onOpenAiSettings && (
                <button type="button" className="gv-nav-item" onClick={() => { onClose(); onOpenAiSettings(); }}>
                  <SparklesIcon size={18} />
                  <span>AI Inventory Settings</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="gv-drawer-ft">
          {demo ? (
            <>
              <div className="gv-drawer-user">
                <div className="gv-user-av demo">GV</div>
                <div className="gv-user-meta">
                  <strong>Live Public Demo</strong>
                  <small>Sample distribution poles · Read-only</small>
                </div>
              </div>
              <div className="gv-drawer-actions">
                <a className="gv-btn-primary sm" href={BASE}>
                  <LogInIcon size={16} />
                  <span>Sign in / Request Access</span>
                </a>
                <a className="gv-drawer-link" href={WEBSITE_URL} target="_blank" rel="noreferrer">
                  <span>GridView UAS Website</span>
                  <ExternalLinkIcon size={14} />
                </a>
              </div>
            </>
          ) : profile ? (
            <>
              <div className="gv-drawer-user">
                <div className="gv-user-av">
                  {(profile.full_name || profile.email).split(/\s+/).map((s) => s[0]).slice(0, 2).join('').toUpperCase()}
                </div>
                <div className="gv-user-meta">
                  <strong>{profile.full_name || profile.email}</strong>
                  <small>{companyName ? `${companyName} · ${profile.role}` : profile.email}</small>
                </div>
              </div>
              <div className="gv-drawer-foot-btns">
                {onOpenAccount && (
                  <button type="button" className="gv-nav-item compact" onClick={() => { onClose(); onOpenAccount(); }}>
                    <SettingsIcon size={16} />
                    <span>Account &amp; Settings</span>
                  </button>
                )}
                <a className="gv-nav-item compact" href={WEBSITE_URL} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon size={16} />
                  <span>GridView Website</span>
                </a>
                {onSignOut && (
                  <button type="button" className="gv-nav-item compact danger" onClick={() => { onClose(); onSignOut(); }}>
                    <LogOutIcon size={16} />
                    <span>Sign Out</span>
                  </button>
                )}
              </div>
            </>
          ) : null}
        </div>
      </aside>
    </>
  );
}
