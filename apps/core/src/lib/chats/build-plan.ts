import type { BuildSlice } from '@uuli/contract';

// Older proposals used one line per branch, without a title or stable ID.
export function normalizeSlices(builds: (string | BuildSlice)[]): BuildSlice[] {
  return builds.map((b, i) =>
    typeof b === 'string'
      ? { id: 'slice-' + (i + 1), title: b.trim().slice(0, 120), brief: b.trim() }
      : b
  );
}

export function planIssue(builds: BuildSlice[]) {
  if (builds.length < 2 || builds.length > 16) return 'Select 2 to 16 slices.';
  if (
    builds.some(
      (b) => !b.title.trim() || !b.brief.trim() || b.title.length > 120 || b.brief.length > 4000
    )
  )
    return 'Give each slice a title and a brief of up to 4,000 characters.';
  if (
    new Set(builds.map((b) => b.id)).size !== builds.length ||
    new Set(builds.map((b) => b.title.trim().toLowerCase())).size !== builds.length
  )
    return 'Use a different title for each slice.';
  if (
    builds.some(
      (b) =>
        (b.scopePaths?.length ?? 0) > 30 ||
        (b.acceptanceCriteria?.length ?? 0) > 30 ||
        [...(b.scopePaths ?? []), ...(b.acceptanceCriteria ?? [])].some((c) => c.length > 500)
    )
  )
    return 'Use up to 30 paths and 30 checks per slice, each up to 500 characters.';
  const waves = new Set(builds.map((b) => b.wave ?? 1));
  if (Array.from(waves).some((w) => !Number.isInteger(w) || w < 1 || w > waves.size))
    return 'Start at wave 1 and include at least one slice in each wave.';
  return '';
}

export function sliceText(slice: BuildSlice) {
  return [
    slice.title,
    slice.brief,
    slice.scopePaths?.length && 'Scope\n' + slice.scopePaths.join('\n'),
    slice.acceptanceCriteria?.length &&
      'Acceptance criteria\n' + slice.acceptanceCriteria.join('\n')
  ]
    .filter(Boolean)
    .join('\n');
}
