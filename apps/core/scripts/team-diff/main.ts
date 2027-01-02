import './style.css';
import { mount } from 'svelte';
import Fixture from './Fixture.svelte';
import RunFixture from './RunFixture.svelte';

const still = location.pathname.startsWith('/still/');
const view = location.pathname.slice(still ? 7 : 1) || 'docked';
const root = document.documentElement;
const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => root.classList.toggle('dark', dark.matches);
theme();
dark.addEventListener('change', theme);
// For pictures from a hidden window, whose animation clock may not run.
if (still)
  setInterval(() => {
    for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
  }, 200);
if (view === 'rtl') root.dir = 'rtl';
if (view === 'check' || view === 'check/run') {
  const { run } = await import('./check.ts');
  await run(view === 'check/run' ? 'TeamRun' : '');
} else if (view === 'run') mount(RunFixture, { target: document.body });
else
  mount(Fixture, {
    target: document.body,
    props: {
      docked: view !== 'standalone',
      task: ['conflict', 'long', 'moved'].includes(view) ? view : 'garden'
    }
  });
