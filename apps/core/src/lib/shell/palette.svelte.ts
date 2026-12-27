import type { Command } from '../ui/commands.ts';
export interface ChatCommands {
  chat: string;
  label: string;
  project: boolean;
  rows: Command[];
}
// Shared by the search button, keyboard shortcut and current screen.
export const palette = $state<{
  open: boolean;
  folder?: string;
  context?: ChatCommands;
  projectActions?: { name: string; open: () => void };
  newChat?: boolean;
  query?: string;
}>({
  open: false
});
