// Only daily reporting uses this clock. Reuse the formatter on each foreground interaction.
const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

export function activityDay(at: number | Date = Date.now()) {
  const parts = Object.fromEntries(clock.formatToParts(at).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join('-');
}
