import type { Command } from '../ui/commands.ts';
export interface ChatCommands {
  chat: string;
  label: string;
  project: boolean;
  rows: Command[];
}
// Whether the "Ask or jump" box is open. The sidebar's field and Command K both open it.
export const palette = $state<{
  open: boolean;
  folder?: string;
  context?: ChatCommands;
  newChat?: boolean;
  query?: string;
}>({
  open: false
});
