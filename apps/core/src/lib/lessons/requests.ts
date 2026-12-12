// The requests the lessons make, in plain TypeScript with no toast: a chat's thread takes a
// lesson back in its reaction Undo, and node loads it without Svelte's compiler.

/** One thing Uuli learned, as `/api/lessons` gives it. */
export interface Lesson {
  id: string;
  kind: 'voice' | 'close' | 'order' | 'question' | 'reaction';
  text: string;
  why: string;
  count: number;
  status: 'active' | 'undone';
  at: string;
}

/** What `/api/lessons` gives: this week's lessons, and the older ones Uuli still goes by. */
export interface Lessons {
  lessons: Lesson[];
  older: Lesson[];
}

/** The lessons, or null when the core refused or did not answer, so none is not "could not read". */
export async function loadLessons(): Promise<Lessons | null> {
  try {
    const r = await fetch('/api/lessons');
    return r.ok ? ((await r.json()) as Lessons) : null;
  } catch {
    return null;
  }
}

/** "Not right": the lesson stops. For a rested question, "Ask again". */
export async function unlearn(id: string): Promise<boolean> {
  try {
    const r = await fetch('/api/lessons', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, undo: true })
    });
    return r.ok && ((await r.json()) as { ok: boolean }).ok;
  } catch {
    return false;
  }
}
