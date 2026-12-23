// Whether the "Ask or jump" box is open. The sidebar's field and Command K both open it.
export const palette = $state<{
  open: boolean;
  folder?: string;
  newChat?: boolean;
  query?: string;
}>({
  open: false
});
