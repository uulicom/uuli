<script lang="ts">
  // One of the user's rules in Settings, Your rules: who it is kept from, who may still know, the
  // words for its place and what may still be said, each with Change and Undo (`RuleLines.svelte`).
  // docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
  import type { Guardrail, RuleEffect } from '@uuli/contract';
  import RuleLines from './RuleLines.svelte';

  let { rule = $bindable() }: { rule: Guardrail & { effect?: RuleEffect } } = $props();
</script>

<RuleLines bind:rule />
