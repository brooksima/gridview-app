import { useEffect, useState } from 'react';

/** Friendly notice when the device has no connection. GridView needs the internet for photos, maps and uploads. */
export default function OfflineBanner() {
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  useEffect(() => {
    const off = () => setOffline(true), on = () => setOffline(false);
    window.addEventListener('offline', off); window.addEventListener('online', on);
    return () => { window.removeEventListener('offline', off); window.removeEventListener('online', on); };
  }, []);
  if (!offline) return null;
  return (
    <div className="ofb" role="status">
      You’re offline. GridView needs a connection to load photos and upload. It will pick back up when you’re online again.
    </div>
  );
}
