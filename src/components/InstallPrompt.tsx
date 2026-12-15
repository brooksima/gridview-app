import { useEffect, useState } from 'react';
import { LOGO } from '../lib/base';

// Chrome/Edge/Android fire this when the app can be installed.
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'gv_install_dismissed_at'; // Android / desktop: ask again after 30 days
const IOS_KEY = 'gv_install_ios_hint_seen';    // iPhone: show the hint only once, ever
const DONE_KEY = 'gv_installed';
const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** iPhone/iPad using Safari (the only iOS browser where the Share → Add to Home Screen hint is right). */
const isIosSafari = () => {
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const otherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS|GSA|FBAN|FBAV|Instagram/.test(ua);
  return ios && /Safari/.test(ua) && !otherBrowser;
};

/** Small, dismissible "Install GridView" banner. Shown a few seconds after load, never when already installed. */
export default function InstallPrompt() {
  const [evt, setEvt] = useState<InstallEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (isStandalone() || get(DONE_KEY)) return;
    let timer: number | undefined;
    const snoozed = () => { const t = Number(get(DISMISS_KEY)); return t > 0 && Date.now() - t < SNOOZE_MS; };

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setEvt(e as InstallEvent);
      if (!snoozed()) timer = window.setTimeout(() => setOpen(true), 6000);
    };
    const onInstalled = () => { set(DONE_KEY, '1'); setOpen(false); setEvt(null); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);

    if (isIosSafari() && !get(IOS_KEY)) {
      setIos(true);
      timer = window.setTimeout(() => setOpen(true), 6000);
    }
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      window.clearTimeout(timer);
    };
  }, []);

  if (!open || (!evt && !ios)) return null;

  const close = () => {
    setOpen(false);
    if (ios) set(IOS_KEY, '1'); else set(DISMISS_KEY, String(Date.now()));
  };
  const install = async () => {
    if (!evt) return;
    setOpen(false);
    await evt.prompt();
    const { outcome } = await evt.userChoice;
    if (outcome === 'accepted') set(DONE_KEY, '1'); else set(DISMISS_KEY, String(Date.now()));
    setEvt(null);
  };

  return (
    <div className="ipb" role="dialog" aria-label="Install GridView">
      <img src={LOGO} alt="" className="ipb-logo" />
      <div className="ipb-txt">
        {ios && !evt ? (
          <><b>Install GridView</b><span>Tap the Share button, then “Add to Home Screen”.</span></>
        ) : (
          <><b>Install GridView</b><span>Add it to your home screen for quick access.</span></>
        )}
      </div>
      {evt && <button className="ipb-go" onClick={install}>Install</button>}
      <button className="ipb-x" onClick={close} aria-label="Dismiss">{evt ? 'Not now' : 'Got it'}</button>
    </div>
  );
}
