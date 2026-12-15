// Offline-safe upload queue.
// Photos the pilot taps "Upload" on are saved on the device (IndexedDB) together with their tags,
// then sent one by one. If there's no signal, or an upload fails, they wait and retry automatically
// when the connection comes back (and every 30 s, and when the app is reopened). Each photo is
// removed from the device as soon as it is safely stored in GridView.
import { supabase } from './supabase';
import { uploadResumable, uploadSmall } from './upload';

export interface QueuedPhoto {
  id: string;                 // photo id (also the file name in storage)
  file: Blob; name: string; type: string;
  thumb: Blob | null;
  row: {
    company_id: string; territory: string | null; circuit: string | null; issue: string | null;
    severity: string; lat: number | null; lng: number | null; taken_at: string | null;
    gimbal_pitch: number | null; is_thermal: boolean; pilot_id: string;
    // direction + slot, read from the original file on the device before upload (optional: older queued items lack them)
    gimbal_yaw?: number | null; flight_yaw?: number | null; angle_slot?: string | null; angle_source?: 'auto' | null;
  };
  addedAt: number;
  attempts: number;
  error?: string;
}
export interface QueueState { items: (Omit<QueuedPhoto, 'file' | 'thumb'> & { size: number; progress: number; uploading: boolean })[]; running: boolean; online: boolean; doneIds: string[] }

const DB = 'gridview-queue', STORE = 'photos';
const CONCURRENCY = 2;
let dbp: Promise<IDBDatabase> | null = null;
const db = () => dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const tx = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => {
  const d = await db();
  return new Promise<T>((res, rej) => { const q = fn(d.transaction(STORE, mode).objectStore(STORE)); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
};
const all = () => tx<QueuedPhoto[]>('readonly', (s) => s.getAll() as IDBRequest<QueuedPhoto[]>);
const put = (p: QueuedPhoto) => tx('readwrite', (s) => s.put(p));
const del = (id: string) => tx('readwrite', (s) => s.delete(id));

let cache: QueuedPhoto[] = [];
const progress = new Map<string, number>();
const active = new Set<string>();
let running = false;
const doneIds: string[] = [];
const subs = new Set<(s: QueueState) => void>();

const snapshot = (): QueueState => ({
  items: cache.map(({ file, thumb: _t, ...rest }) => ({ ...rest, size: file.size, progress: progress.get(rest.id) ?? 0, uploading: active.has(rest.id) })),
  running, online: navigator.onLine, doneIds: [...doneIds],
});
const emit = () => { const s = snapshot(); subs.forEach((f) => f(s)); };

export function subscribe(fn: (s: QueueState) => void) { subs.add(fn); fn(snapshot()); return () => { subs.delete(fn); }; }

export async function refresh() { try { cache = (await all()).sort((a, b) => a.addedAt - b.addedAt); } catch { /* private mode etc. */ } emit(); }

export async function enqueue(photos: QueuedPhoto[]) {
  for (const p of photos) {
    try { await put(p); } catch { /* storage full: still try to send from memory */ }
    cache.push(p);
  }
  emit();
  void run();
}

export async function remove(id: string) { await del(id).catch(() => {}); cache = cache.filter((c) => c.id !== id); emit(); }
export function clearDone() { doneIds.length = 0; emit(); }

async function sendOne(p: QueuedPhoto) {
  const ext = (p.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
  const path = p.row.company_id + '/' + p.id + '.' + ext;
  const thumbPath = p.thumb ? p.row.company_id + '/thumbs/' + p.id + '.jpg' : null;
  const file = p.file instanceof File ? p.file : new File([p.file], p.name, { type: p.type });
  await uploadResumable(path, file, p.type || 'image/jpeg', (f) => { progress.set(p.id, f * 0.95); emit(); });
  if (p.thumb && thumbPath) await uploadSmall(thumbPath, p.thumb, 'image/jpeg');
  const { error } = await supabase.from('photos').upsert({ id: p.id, ...p.row, storage_path: path, thumb_path: thumbPath, original_name: p.name }, { onConflict: 'id', ignoreDuplicates: true });
  if (error) throw error;
}

export async function run() {
  if (running || !navigator.onLine) { emit(); return; }
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  running = true; emit();
  let lock: WakeLockSentinel | null = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
  try {
    const work = cache.filter((c) => !active.has(c.id));
    let i = 0;
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      while (i < work.length && navigator.onLine) {
        const p = work[i++];
        active.add(p.id); progress.set(p.id, 0); emit();
        try {
          await sendOne(p);
          await del(p.id).catch(() => {});
          cache = cache.filter((c) => c.id !== p.id);
          doneIds.push(p.id);
        } catch (e) {
          p.attempts += 1; p.error = navigator.onLine ? (e as Error).message : 'Waiting for signal';
          await put(p).catch(() => {});
        } finally { active.delete(p.id); progress.delete(p.id); emit(); }
      }
    }));
  } finally {
    lock?.release().catch(() => {});
    running = false; emit();
  }
}

let started = false;
/** Call once at app start (signed-in staff). Resumes anything left from earlier and retries on reconnect. */
export function startQueue() {
  if (started) return; started = true;
  void refresh().then(run);
  window.addEventListener('online', () => { emit(); void run(); });
  window.addEventListener('offline', emit);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void run(); });
  setInterval(() => { if (cache.length && !running) void run(); }, 30000);
}
