import { dateWords, startOfDay, WEEKDAYS, weekdayOf, zonedClockParts } from '@uuli/contract';

export function greetingForHour(hour: number) {
  return hour < 5
    ? 'Up late'
    : hour < 12
      ? 'Good morning'
      : hour < 18
        ? 'Good afternoon'
        : 'Good evening';
}

export function homeTime(at: Date | number, timeZone?: string) {
  const { hour, day } = zonedClockParts(at, timeZone);
  return {
    hello: greetingForHour(hour),
    day,
    today: WEEKDAYS[weekdayOf(day)] + ', ' + dateWords(day, startOfDay(day))
  };
}

export function msUntilNextGreetingCheck(at: Date | number, timeZone?: string) {
  const { hour, minute, second } = zonedClockParts(at, timeZone);
  const next = [5, 12, 18].find((boundary) => boundary > hour) ?? 24;
  const remaining =
    ((next - hour) * 3600 - minute * 60 - second) * 1000 - new Date(at).getMilliseconds();
  return Math.min(15 * 60_000, remaining + 100);
}
