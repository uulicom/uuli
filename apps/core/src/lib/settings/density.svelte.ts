import { toast } from '../ui/toast.svelte.ts';
export type Density = 'comfortable' | 'compact';
const key = 'uuli.appearance.density';
function read(): Density {
  try {
    return localStorage.getItem(key) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}
export const density = $state({ value: read() });
export function chooseDensity(value: Density) {
  density.value = value;
  try {
    localStorage.setItem(key, value);
  } catch {
    toast('Density changed for this window only.');
  }
}
