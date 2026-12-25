// The local loading window works even when the core cannot answer.
(() => {
  const shell = window.__TAURI_INTERNALS__;
  if (!shell?.invoke) return;
  const title = document.getElementById('title');
  const detail = document.getElementById('detail');
  const install = document.getElementById('install');
  const open = document.getElementById('open');
  const quit = document.getElementById('quit');
  const save = document.getElementById('export');
  const result = document.getElementById('result');
  const elapsed = document.getElementById('elapsed');
  const transfer = document.getElementById('transfer');
  const arc = document.getElementById('arc');
  const percent = document.getElementById('percent');
  const bytes = document.getElementById('bytes');
  const note = document.getElementById('note');

  function showDownload(data) {
    transfer.hidden = !data;
    note.hidden = !data?.note;
    if (!data) return;
    if (note.textContent !== data.note) note.textContent = data.note;
    if (bytes.textContent !== data.detail) bytes.textContent = data.detail;
    const known = data.percent != null;
    percent.hidden = !known;
    if (known) {
      percent.textContent = data.percent + '%';
      transfer.setAttribute('aria-valuenow', data.percent);
    } else {
      transfer.removeAttribute('aria-valuenow');
    }
    transfer.setAttribute('aria-valuetext', data.detail);
    arc.setAttribute('stroke-dashoffset', 100 - (data.percent ?? 25));
  }
  const steps = {
    checking: 'Checking whether Uuli is already open',
    files: 'Checking the files Uuli needs',
    unlock: 'Checking whether you need to unlock Uuli',
    encryption: 'Checking for changes to memory protection',
    storage: 'Opening your saved data',
    environment: 'Finding your installed tools',
    starting: 'Getting Uuli ready on this computer',
    signIn: 'Connecting to Uuli on this computer',
    memory: 'Opening Uuli’s memory',
    requests: 'Checking for unfinished requests',
    search: 'Restoring your search settings',
    drafts: 'Checking for unsent replies',
    ready: 'Waiting for Uuli to respond',
    window: 'Opening your window'
  };
  const issues = {
    busy: 'Another app is using Uuli’s connection. Quit any other copies of Uuli and try again.',
    missingFiles: 'Uuli couldn’t find all the files it needs. Try reinstalling the app.',
    key: 'Uuli couldn’t set up a private connection. Try opening it again.',
    profile: 'Uuli couldn’t set up a fresh profile.',
    locked: 'Uuli stayed locked. Open it again and use Touch ID or your Mac password.',
    encryption:
      'Uuli kept your original folder. Check free space, quit other copies of Uuli, then reopen and retry encryption in Settings.',
    storage:
      'Uuli couldn’t open your encrypted memory. Check free space and restart your Mac. Your memory wasn’t reset.',
    keychain:
      'Unlock your login keychain and try again. Keep the Uuli folder and its keychain item together.',
    launch: 'Uuli couldn’t start on this computer.',
    version: 'This version of Uuli couldn’t open your saved memory.',
    space: 'There isn’t enough free space to continue.',
    access: 'Uuli couldn’t access a file it needs.',
    core: 'A step couldn’t finish. Uuli is still trying.',
    retrying: 'Uuli stopped unexpectedly and will try again.',
    timedOut: 'Uuli stopped waiting for a response.',
    restarts: 'Uuli stopped after several tries.',
    window: 'Uuli couldn’t open its window.'
  };
  let timer;
  let shown;
  let version = null;
  let request = 0;

  function progress({ step, issue, seconds, stopped }) {
    const current = steps[step] || 'Opening Uuli';
    const slow = seconds >= 10;
    const key = [step, issue, slow, stopped].join('/');
    if (shown !== key) {
      shown = key;
      title.textContent = issue || stopped ? 'Uuli ran into a problem' : current + '…';
      detail.hidden = !issue;
      const last = ['retrying', 'timedOut', 'restarts', 'core'].includes(issue)
        ? ' The last step was ' + current[0].toLowerCase() + current.slice(1) + '.'
        : '';
      detail.textContent = issue ? issues[issue] + last : '';
      install.hidden = open.hidden = true;
      save.hidden = !stopped && !issue && !slow;
      quit.hidden = !stopped;
    }
    elapsed.hidden = stopped || seconds < 2;
    const time = seconds + ' seconds on this step';
    if (!elapsed.hidden && elapsed.textContent !== time) elapsed.textContent = time;
  }

  async function refresh(action) {
    clearTimeout(timer);
    const id = ++request;
    const state = await shell.invoke('launch_update', { action, version }).catch(() => null);
    if (id !== request) return;
    if (!state) {
      timer = setTimeout(() => refresh('status'), 500);
      return;
    }
    const { phase } = state;
    showDownload(phase === 'offer' || phase === 'downloading' ? state.progress : null);
    if (phase === 'waiting' && state.startup) {
      progress(state.startup);
      if (!state.startup.stopped) timer = setTimeout(() => refresh('status'), 200);
      return;
    }
    if (phase !== shown) {
      quit.hidden = save.hidden = result.hidden = elapsed.hidden = true;
      shown = phase;
      version = state.version;
      const copy = {
        checking: ['Checking for updates…', 'You can open Uuli while we check.'],
        offer: [
          `Uuli ${version} is available`,
          state.systemApproval
            ? 'Your system will ask for permission to install. You can also update later in Settings.'
            : 'Install and restart, or open Uuli and update later in Settings.'
        ],
        downloading: [
          `Downloading Uuli ${version}…`,
          'Opening Uuli now will postpone installation.'
        ],
        installing: [
          `Installing Uuli ${version}…`,
          'Uuli will reopen when the update is complete.'
        ],
        failed: [
          state.failure || 'Uuli couldn’t update right now',
          'Try again in Settings under Software updates.'
        ],
        open: ['Opening Uuli…', '']
      }[phase];
      if (copy) {
        title.textContent = copy[0];
        detail.hidden = !copy[1];
        detail.textContent = copy[1];
        install.hidden = phase !== 'offer';
        open.hidden = phase === 'installing' || phase === 'open';
      }
    }
    timer = setTimeout(() => refresh('status'), 200);
  }

  quit.onclick = () => refresh('quit');
  save.onclick = async () => {
    if (save.disabled) return;
    save.disabled = true;
    result.hidden = true;
    const outcome = await shell.invoke('startup_export').catch(() => 'failed');
    save.disabled = false;
    result.textContent =
      {
        saved: 'Report saved. Nothing was sent.',
        exists: 'That name is taken. Choose a new file name.',
        failed: 'Couldn’t save the report. Try another folder.'
      }[outcome] || '';
    result.hidden = !result.textContent || save.hidden;
  };
  install.onclick = () => refresh('install');
  open.onclick = () => refresh('open');
  refresh('status');
})();
