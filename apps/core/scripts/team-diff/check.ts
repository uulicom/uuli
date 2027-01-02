// Uses the real component the way a person does, then lists what held and what did not.
import { mount, unmount } from 'svelte';
import Fixture from './Fixture.svelte';
import RunFixture from './RunFixture.svelte';
import { files } from './sample.ts';

// Messages keep their pace in a hidden window, where timers slow to one a second.
async function wait(ms: number) {
  const until = performance.now() + ms;
  while (performance.now() < until)
    await new Promise((done) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = done;
      port2.postMessage(0);
    });
}
async function until<T>(check: () => T, what: string, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const found = check();
    if (found) return found;
    await wait(20);
  }
  throw new Error('Timed out: ' + what);
}
function equal(a: unknown, b: unknown, what: string) {
  if (!Object.is(a, b)) throw new Error(`${what}: got ${a}, expected ${b}`);
}

type Screen = ReturnType<typeof screen>;
function screen(stage: HTMLElement) {
  const all = <T extends HTMLElement>(selector: string) => [
    ...stage.querySelectorAll<T>('[aria-label="Team diff"] ' + selector)
  ];
  const find = (path: string) =>
    all<HTMLButtonElement>('button[data-path]').find((b) => b.dataset.path === path);
  return {
    has: (path: string) => !!find(path),
    row: (path: string) => {
      const row = find(path);
      if (!row) throw new Error('No row for ' + path);
      return row;
    },
    rows: () => all('button[data-path]').length,
    list: () => all('[tabindex="-1"]')[0],
    filter: () => all<HTMLInputElement>('input[type=search]')[0],
    button: (name: string) =>
      all<HTMLButtonElement>('button').find((b) => (b.ariaLabel ?? b.textContent.trim()) === name),
    diff: () => all('.line')[0]?.closest<HTMLElement>('[class*="@container"]'),
    text: () => stage.textContent
  };
}
async function type(field: HTMLInputElement, value: string) {
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(20);
}
// A hidden window may not run its animation clock, so take each slide to its end.
async function settled(stage: HTMLElement) {
  for (const a of stage.getAnimations({ subtree: true }))
    if (a instanceof CSSTransition) a.finish();
  await wait(20);
}

const back = (ui: Screen) => ui.button('Back to files')?.click();
const asked = () =>
  performance.getEntriesByType('resource').filter((e) => /\/api\/agents.*[?&]path=/.test(e.name));
const sliding = (stage: HTMLElement) =>
  stage
    .getAnimations({ subtree: true })
    .filter((a) => a instanceof CSSTransition && a.transitionProperty === 'translate').length;

const scroller = (ui: Screen) =>
  [...(ui.diff()?.querySelectorAll('*') ?? [])].find((e) => e.scrollHeight > e.clientHeight + 200);

type Post = (next?: typeof files) => void;
const checks: Record<string, (stage: HTMLElement, ui: Screen, post: Post) => Promise<void>> = {
  async 'Back keeps the closed folders, selected file, focus and scroll'(stage, ui) {
    ui.row('docs/guide/').click();
    await until(() => !ui.has('docs/guide/start.md'), 'the folder to close');
    const list = ui.list();
    list.scrollTop = 620;
    const path = 'src/plants/plant-20.ts';
    // A row has to be in view before someone can click it.
    ui.row(path).scrollIntoView({ block: 'nearest' });
    ui.row(path).focus({ preventScroll: true });
    const place = list.scrollTop;
    equal(place > 300, true, 'a list part way down');
    ui.row(path).click();
    const button = await until(() => ui.button('Back to files'), 'the back button');
    await until(ui.diff, 'the diff');
    await settled(stage);
    equal(document.activeElement, button, 'focus in the diff');
    equal(getComputedStyle(list.parentElement!).visibility, 'hidden', 'list behind the diff');
    const box = ui.diff()!.getBoundingClientRect();
    equal(Math.round(box.width), stage.clientWidth, 'diff width');
    equal(Math.round(box.left), Math.round(stage.getBoundingClientRect().left), 'diff edge');
    back(ui);
    await until(() => !ui.button('Back to files'), 'the list');
    await settled(stage);
    equal(ui.list(), list, 'the same list');
    equal(list.scrollTop, place, 'scroll');
    equal(document.activeElement, ui.row(path), 'focus in the list');
    equal(ui.row(path).ariaCurrent, 'true', 'selected file');
    equal(ui.row('docs/guide/').ariaExpanded, 'false', 'closed folder');
    equal(ui.row('src/plants/').ariaExpanded, 'true', 'open folder');
  },
  async 'Opening the same file again keeps its diff and its place'(stage, ui) {
    const before = asked().length;
    ui.row('src/search.ts').click();
    await until(ui.diff, 'the diff');
    const canvas = await until(() => scroller(ui), 'a long diff');
    canvas.scrollTop = 480;
    back(ui);
    await settled(stage);
    ui.row('src/search.ts').click();
    await settled(stage);
    equal(canvas.isConnected, true, 'the same diff');
    equal(canvas.scrollTop, 480, 'diff scroll');
    equal(asked().length - before, 1, 'requests');
  },
  async 'A diff that failed loads again'(stage, ui) {
    await fetch('/api/fail-next');
    ui.row('README.md').click();
    await until(() => ui.text().includes('No tracked diff available'), 'the failure');
    back(ui);
    await settled(stage);
    ui.row('README.md').click();
    await until(ui.diff, 'the diff');
  },
  async 'Search opens folders, survives the diff and gives back the closed ones'(stage, ui) {
    ui.row('src/').click();
    await until(() => !ui.has('src/search.ts'), 'the folder to close');
    await type(ui.filter(), 'search');
    equal(ui.has('src/search.ts'), true, 'match in a closed folder');
    equal(ui.has('README.md'), false, 'file that does not match');
    ui.row('src/search.ts').click();
    await until(ui.diff, 'the diff');
    back(ui);
    await settled(stage);
    equal(ui.filter().value, 'search', 'search');
    equal(document.activeElement, ui.row('src/search.ts'), 'focus');
    await type(ui.filter(), '');
    equal(ui.row('src/').ariaExpanded, 'false', 'closed folder');
    await type(ui.filter(), 'nothing like this');
    equal(ui.text().includes('No matches in these files.'), true, 'empty search');
  },
  async 'The slide runs on the motion token and stops when it is zero'(stage, ui) {
    ui.row('src/search.ts').click();
    await until(() => ui.button('Back to files'), 'the diff');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    equal(sliding(stage), reduced ? 0 : 2, 'moving panels');
    await settled(stage);
    document.documentElement.style.setProperty('--motion-base', '0ms');
    back(ui);
    await until(() => !ui.button('Back to files'), 'the list');
    equal(sliding(stage), 0, 'moving panels without motion');
    equal(document.activeElement, ui.row('src/search.ts'), 'focus without motion');
  },
  async 'Wide keeps the list beside the diff, and changing size does not slide'(stage, ui) {
    stage.style.width = '1100px';
    await until(() => ui.button('Files'), 'the wide layout');
    ui.row('src/search.ts').click();
    await until(ui.diff, 'the diff');
    const list = ui.list().parentElement!.getBoundingClientRect();
    const diff = ui.diff()!.getBoundingClientRect();
    equal(Math.round(diff.left), Math.round(list.right), 'side by side');
    equal(!!ui.button('Back to files'), false, 'back button');
    equal(stage.querySelectorAll('.line.split').length > 0, true, 'split columns');
    ui.button('Files')?.click();
    await until(() => !ui.list().offsetParent, 'the list to hide');
    ui.button('Files')?.click();
    await until(() => ui.list().offsetParent, 'the list to show');
    stage.style.width = '420px';
    await until(() => ui.button('Back to files') || !ui.button('Files'), 'the narrow layout');
    equal(sliding(stage), 0, 'slide on resize');
  },
  async 'A team update refreshes the open diff and keeps every place'(stage, ui, post) {
    ui.row('docs/guide/').click();
    ui.row('src/search.ts').click();
    const canvas = await until(() => scroller(ui), 'a long diff');
    canvas.scrollTop = 480;
    await fetch('/api/newer?on');
    const before = asked().length;
    post([...files, { path: 'src/added-later.ts', added: 1, removed: 0 }]);
    await until(() => asked().length > before, 'the diff to be read again');
    await wait(60);
    equal(canvas.isConnected, true, 'the same diff view');
    equal(canvas.scrollTop, 480, 'diff scroll');
    equal(!!ui.button('Back to files'), true, 'still in the diff');
    canvas.scrollTop = 0;
    await until(() => ui.text().includes('limit = 75'), 'the newer text');
    back(ui);
    await settled(stage);
    equal(ui.row('docs/guide/').ariaExpanded, 'false', 'closed folder');
    equal(ui.has('src/added-later.ts'), true, 'the new file');
    equal(document.activeElement, ui.row('src/search.ts'), 'focus');
    // The same files again, as polling sends them, with a read that fails.
    ui.row('src/search.ts').click();
    await settled(stage);
    await fetch('/api/fail-next');
    post();
    await until(() => ui.text().includes('This is the previous diff.'), 'the failure note');
    equal(ui.text().includes('limit = 75'), true, 'the last diff that loaded');
  },
  async 'A long line scrolls inside its column and never pushes the other away'(stage, ui) {
    stage.style.width = '1100px';
    await until(() => ui.button('Files'), 'the wide layout');
    const long = files.find((f) => f.path.includes('very-long'))!.path;
    ui.row(long).click();
    const canvas = await until(
      () => stage.querySelector<HTMLElement>('[aria-label="Changed lines"]'),
      'the diff'
    );
    await until(() => canvas.scrollWidth > canvas.clientWidth, 'room to scroll');
    const columns = () =>
      [...canvas.querySelectorAll('.line.split')].flatMap((line) =>
        line.children.length === 2
          ? [...line.children].map((cell) => cell.getBoundingClientRect())
          : []
      );
    const view = canvas.getBoundingClientRect();
    const aligned = (when: string) => {
      const middle = view.left + canvas.clientWidth / 2;
      columns().forEach((cell, i) => {
        const near = (a: number, b: number) => Math.abs(a - b) <= 1;
        equal(near(cell.left, i % 2 ? middle : view.left), true, `column start ${when}`);
        equal(near(cell.width, canvas.clientWidth / 2), true, `column width ${when}`);
      });
    };
    equal(columns().length > 4, true, 'rows');
    aligned('at rest');
    canvas.scrollLeft = canvas.scrollWidth;
    await wait(60);
    aligned('scrolled');
    const end = [...canvas.querySelectorAll('.cell.added .code')].at(-1)!.getBoundingClientRect();
    equal(end.right <= view.left + canvas.clientWidth + 1, true, 'the end of the line is in view');
    equal(end.right > view.left + canvas.clientWidth / 2, true, 'and in its own column');
  },
  async 'A conflict opens its file, and a new version leaves someone in the list'(stage, ui) {
    await until(() => ui.button('Back to files') && ui.diff(), 'the conflicting file');
    equal(sliding(stage), 0, 'slide without a click');
    stage.style.width = '1100px';
    const line = await until(() => stage.querySelector('.line.split'), 'the columns');
    await wait(40);
    const name = [...stage.querySelectorAll('[title]')].find((e) =>
      e.textContent?.includes('Worker ·')
    );
    const gap = name!.getBoundingClientRect().left - line.children[1].getBoundingClientRect().left;
    equal(Math.abs(gap) <= 1, true, 'column names over their columns');
    stage.style.width = '420px';
    await until(() => ui.button('Back to files'), 'the narrow layout');
    back(ui);
    await settled(stage);
    const before = asked().length;
    ui.button('Review merge')?.click();
    await until(() => asked().length > before, 'the reviewed version');
    await wait(40);
    equal(!!ui.button('Back to files'), false, 'pulled out of the list');
    equal(ui.row('src/search.ts').ariaCurrent, 'true', 'selected file');
  },
  async 'Column names and a long line stay aligned at 720px and wide, light and dark'(stage, ui) {
    const root = document.documentElement;
    const was = root.classList.contains('dark');
    try {
      for (const dark of [true, false])
        for (const width of [720, 1100]) {
          const when = `at ${width} ${dark ? 'dark' : 'light'}`;
          root.classList.toggle('dark', dark);
          stage.style.width = width + 'px';
          await until(() => ui.button('Files'), 'the wide layout');
          const split = await until(
            () =>
              [...stage.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Split'),
            'the view choice'
          );
          split.click();
          const canvas = await until(
            () => stage.querySelector<HTMLElement>('[aria-label="Changed lines"]'),
            'the diff'
          );
          await until(() => canvas.querySelector('.line.split .cell + .cell'), 'the columns');
          await until(() => canvas.scrollWidth > canvas.clientWidth, 'room to scroll');
          const heading = canvas.previousElementSibling!;
          equal(heading.children.length, 2, 'column names');
          for (const left of [0, canvas.scrollWidth]) {
            canvas.scrollLeft = left;
            await wait(60);
            const at = `${when} ${left ? 'scrolled' : 'at rest'}`;
            for (const line of canvas.querySelectorAll('.line.split')) {
              if (line.children.length !== 2) continue;
              [...line.children].forEach((cell, i) => {
                const a = cell.getBoundingClientRect(),
                  b = heading.children[i].getBoundingClientRect();
                equal(Math.abs(a.left - b.left) <= 1, true, 'column start ' + at);
                equal(Math.abs(a.width - b.width) <= 1, true, 'column width ' + at);
              });
            }
          }
          const region = stage.querySelector('[role=region]')!;
          equal(region.scrollWidth, region.clientWidth, 'panel ' + when);
        }
    } finally {
      root.classList.toggle('dark', was);
    }
  },
  async 'Nothing spills sideways at any width'(stage, ui) {
    for (const width of [300, 340, 420, 679, 680, 1100]) {
      stage.style.width = width + 'px';
      await wait(40);
      for (const path of ['', 'src/search.ts']) {
        if (path) ui.row(path).click();
        await wait(40);
        await settled(stage);
        const region = stage.querySelector('[role=region]')!;
        equal(region.scrollWidth, region.clientWidth, `panel at ${width}`);
        const list = ui.list();
        if (list.offsetParent) equal(list.scrollWidth, list.clientWidth, `list at ${width}`);
      }
      if (ui.button('Back to files')) back(ui);
      else ui.row('src/search.ts').click();
      await settled(stage);
    }
  }
};

type Update = (next: { version?: number; task?: string }) => void;
const limit = (ui: Screen, n: number) => ui.text().includes('limit = ' + n);
/** Leave a folder closed, the list and the diff part way down, and a file open. */
async function settle(stage: HTMLElement, ui: Screen) {
  ui.row('docs/guide/').click();
  await until(() => !ui.has('docs/guide/start.md'), 'the folder to close');
  const path = 'src/plants/plant-20.ts';
  const list = ui.list();
  list.scrollTop = 620;
  ui.row(path).scrollIntoView({ block: 'nearest' });
  const place = list.scrollTop;
  ui.row(path).click();
  const canvas = await until(() => scroller(ui), 'a long diff');
  await settled(stage);
  equal(limit(ui, 50), true, 'the first text');
  canvas.scrollTop = 480;
  return { path, list, place, canvas };
}
async function kept(stage: HTMLElement, ui: Screen, was: Awaited<ReturnType<typeof settle>>) {
  equal(was.canvas.isConnected, true, 'the same diff view');
  equal(was.canvas.scrollTop, 480, 'diff scroll');
  if (ui.button('Back to files')) {
    back(ui);
    await settled(stage);
  }
  equal(ui.list(), was.list, 'the same list');
  equal(was.list.scrollTop, was.place, 'list scroll');
  equal(ui.row(was.path).ariaCurrent, 'true', 'selected file');
  equal(ui.row('docs/guide/').ariaExpanded, 'false', 'closed folder');
  equal(ui.row('src/plants/').ariaExpanded, 'true', 'open folder');
}
// The real TeamRun, whose ticket and details arrive separately.
const runs: Record<string, (stage: HTMLElement, ui: Screen, update: Update) => Promise<void>> = {
  async 'A new ticket version reads the diff again and keeps every place'(stage, ui, update) {
    const was = await settle(stage, ui);
    // The list can hear of the new version before the details have it.
    update({ version: 2 });
    await wait(200);
    equal(was.canvas.isConnected, true, 'the diff while the two disagree');
    const before = asked().length;
    await fetch('/api/newer?on');
    await fetch('/api/run?version=2');
    await until(() => asked().length > before, 'the diff to be read again', 200);
    await wait(60);
    was.canvas.scrollTop = 0;
    await until(() => limit(ui, 75), 'the newer text');
    equal(limit(ui, 50), false, 'the old text');
    was.canvas.scrollTop = 480;
    await wait(40);
    await kept(stage, ui, was);
  },
  async 'A slow answer for an old version never replaces the new one'(stage, ui, update) {
    const was = await settle(stage, ui);
    was.canvas.scrollTop = 0;
    await fetch('/api/hold');
    await fetch('/api/run?version=2');
    update({ version: 2 });
    await wait(200);
    await fetch('/api/newer?on');
    await fetch('/api/run?version=3');
    update({ version: 3 });
    await until(() => limit(ui, 75), 'the newest text');
    await fetch('/api/release');
    await wait(200);
    equal(limit(ui, 75), true, 'the newest text after the old answer');
    equal(limit(ui, 50), false, 'the old text');
  },
  async 'Losing the connection says so and keeps every place'(stage, ui, update) {
    const was = await settle(stage, ui);
    await fetch('/api/run?version=2&outage');
    update({ version: 2 });
    const lost = () => stage.textContent.includes('Couldn’t refresh this team’s updates.');
    await until(lost, 'the alert');
    equal(was.canvas.isConnected, true, 'the diff while reconnecting');
    await fetch('/api/newer?on');
    await fetch('/api/run?version=2');
    await until(() => !lost(), 'the connection', 400);
    await wait(100);
    was.canvas.scrollTop = 0;
    await until(() => limit(ui, 75), 'the newer text');
    was.canvas.scrollTop = 480;
    await wait(40);
    await kept(stage, ui, was);
  },
  async 'Another task starts fresh'(stage, ui, update) {
    const was = await settle(stage, ui);
    update({ task: 'another' });
    await until(() => !was.canvas.isConnected, 'the old task to go');
    await until(() => ui.has('docs/guide/start.md'), 'every folder open');
    equal(!!ui.button('Back to files'), false, 'no file open');
  }
};

/** Give words from a label to run only those checks. */
export async function run(only = '') {
  performance.setResourceTimingBufferSize(5000);
  const title = document.createElement('h1');
  title.style.cssText = 'padding:16px 16px 0;font:600 18px system-ui';
  const report = document.createElement('ol');
  report.style.cssText = 'padding:8px 16px;font:14px/1.7 system-ui';
  document.body.append(title, report);
  const all = [
    ...[true, false].flatMap((docked) =>
      Object.entries(checks).map(([name, check]) => ({
        label: (docked ? 'Team panel' : 'Mission Control') + ' · ' + name,
        width: 420,
        start(target: HTMLElement) {
          const task = name.startsWith('A conflict')
            ? 'conflict'
            : name.startsWith('Column names')
              ? 'long'
              : 'garden';
          const fixture = mount(Fixture, { target, props: { docked, task } });
          const { post } = fixture as { post: Post };
          return { fixture, check: (ui: Screen) => check(target, ui, post) };
        }
      }))
    ),
    ...[420, 1100].flatMap((width) =>
      Object.entries(runs).map(([name, check]) => ({
        label: `TeamRun at ${width} · ${name}`,
        width,
        start(target: HTMLElement) {
          const fixture = mount(RunFixture, { target });
          const { update } = fixture as { update: Update };
          return { fixture, check: (ui: Screen) => check(target, ui, update) };
        }
      }))
    )
  ].filter(({ label }) => label.includes(only));
  let passed = 0,
    done = 0;
  for (const { label, width, start } of all) {
    const line = document.createElement('li');
    line.textContent = 'Running · ' + label;
    report.append(line);
    // Under the report, and still drawn, so sizes and focus are real.
    const stage = document.createElement('div');
    stage.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;z-index:-1';
    stage.style.width = width + 'px';
    document.body.append(stage);
    // A check that failed, or a page closed part way, can leave the sample server changed.
    for (const reset of ['newer', 'run', 'release']) await fetch('/api/' + reset);
    const { fixture, check } = start(stage);
    try {
      const ui = screen(stage);
      await until(() => ui.rows() >= files.length, 'the files');
      await wait(40);
      await check(ui);
      passed++;
      line.textContent = 'Passed · ' + label;
    } catch (error) {
      line.textContent = `FAILED · ${label} · ${error instanceof Error ? error.message : error}`;
    }
    document.documentElement.style.removeProperty('--motion-base');
    await unmount(fixture);
    stage.remove();
    title.textContent = `${passed} of ${++done} passed, ${all.length - done} to go`;
  }
  document.body.dataset.result = passed === all.length ? 'passed' : 'failed';
}
