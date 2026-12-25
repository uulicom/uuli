type Bridge = {
  invoke(command: string, args: Record<string, unknown>): Promise<{ portal: boolean }>;
};
const bridge = (globalThis as { __TAURI_INTERNALS__?: Bridge }).__TAURI_INTERNALS__;
export const hud = $state({ enabled: true, keys: false, portal: false, busy: false, notice: '' });
const stateKey = 'uuli.desktop.hud';
let watching = false;

// Daily Dev can reopen on the landing page even after the dashboard has
// been used. Never create a first-run HUD or change a hidden preference here.
export function restoreHud() {
  if (!bridge) return;
  const saved = localStorage.getItem(stateKey);
  if (saved === 'visible' || saved === 'shortcut') void startHud();
}

export async function startHud(enabled?: boolean, keys?: boolean, setup = false) {
  if (!bridge || hud.busy) return;
  if (!watching) {
    watching = true;
    window.addEventListener('hud-shortcuts', (e) => {
      const state = (e as CustomEvent).detail;
      hud.notice =
        state === 'ready'
          ? 'Shortcuts enabled for this session.'
          : state === 'partial'
            ? 'Some shortcuts are unavailable.'
            : state === 'cancelled'
              ? 'Setup cancelled.'
              : 'This desktop does not offer global shortcuts. Use the buttons on the HUD.';
    });
  }
  const last = localStorage.getItem(stateKey);
  const show = enabled ?? last !== 'hidden';
  const bind = keys ?? last === 'shortcut';
  hud.busy = true;
  hud.notice = '';
  try {
    const result = await bridge.invoke('hud_settings', { enabled: show, keys: bind, setup });
    hud.portal = result.portal;
    hud.enabled = show;
    hud.keys = show && bind && !hud.portal;
    localStorage.setItem(stateKey, !show ? 'hidden' : hud.keys ? 'shortcut' : 'visible');
  } catch {
    hud.enabled = last !== 'hidden';
    hud.keys = false;
    hud.notice = bind
      ? 'Uuli could not register Ctrl + Alt + D. Another app may be using it.'
      : 'Uuli could not change the HUD. Try again.';
  } finally {
    hud.busy = false;
  }
}
