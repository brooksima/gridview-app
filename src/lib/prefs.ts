// Device preferences (stored only on this device).
const SUN = 'gv_sun_mode';
export const getSun = () => localStorage.getItem(SUN) === '1';
export function applySun(on = getSun()) { document.documentElement.classList.toggle('sun', on); }
export function setSun(on: boolean) { localStorage.setItem(SUN, on ? '1' : '0'); applySun(on); }
