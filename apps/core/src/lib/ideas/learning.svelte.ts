import { toast } from '#lib/ui/toast.svelte.ts';
import { lessonProgress, type LessonProgress } from './lessons.ts';

const key = 'uuli.home.learn';

function read() {
  try {
    return lessonProgress(
      JSON.parse(localStorage.getItem(key) ?? 'null'),
      localStorage.getItem('uuli.home.learn.collapsed') === 'yes'
    );
  } catch {
    return lessonProgress(null);
  }
}

export const learning = $state({ progress: read() });

export function saveProgress(progress: LessonProgress) {
  learning.progress = progress;
  try {
    localStorage.setItem(key, JSON.stringify(progress));
  } catch {
    toast('Your lesson preferences will last until you close this window.');
  }
}

export function showLearning(visible: boolean) {
  saveProgress({ ...learning.progress, visible, collapsed: false });
}

export function watchLearning() {
  function sync(event: StorageEvent) {
    if (event.key === key || event.key === null) learning.progress = read();
  }
  window.addEventListener('storage', sync);
  return () => window.removeEventListener('storage', sync);
}
