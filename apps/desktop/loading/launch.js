// Only the bundled loading window can ask for this launch's update.
(() => {
  const shell = window.__TAURI_INTERNALS__;
  if (!shell?.invoke) return;
  const title = document.getElementById('title');
  const detail = document.getElementById('detail');
  const install = document.getElementById('install');
  const open = document.getElementById('open');
  let timer;
  let shown;
  let version = null;
  let request = 0;

  async function refresh(action) {
    clearTimeout(timer);
    const id = ++request;
    const state = await shell.invoke('launch_update', { action, version }).catch(() => null);
    if (id !== request || !state) return;
    const { phase } = state;
    if (phase !== shown) {
      shown = phase;
      version = state.version;
      const copy = {
        checking: ['Checking for updates…', 'You can open Uuli while we check.'],
        offer: [
          `Uuli ${version} is available`,
          'Install and restart, or open Uuli and update later in Settings.'
        ],
        downloading: [
          `Downloading Uuli ${version}…`,
          'Opening Uuli now will postpone installation.'
        ],
        installing: [
          `Installing Uuli ${version}…`,
          'Uuli will reopen when the update is complete.'
        ],
        failed: ['Uuli couldn’t update right now', 'Try again in Settings under Software updates.'],
        open: ['Opening Uuli…', '']
      }[phase];
      if (copy) {
        title.textContent = copy[0];
        detail.textContent = copy[1];
        install.hidden = phase !== 'offer';
        open.hidden = phase === 'installing' || phase === 'open';
      }
    }
    if (phase !== 'open') timer = setTimeout(() => refresh('status'), 200);
  }

  install.onclick = () => refresh('install');
  open.onclick = () => refresh('open');
  refresh('status');
})();
