const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const resetPattern =
  /\bresets\s+(?:(?:on\s+)?([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?:\s*\(([^)]+)\))?/i;

type Parts = [year: number, month: number, day: number];

function zoneParts(epoch: number, timeZone: string | undefined) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(epoch);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    date: [get("year"), get("month") - 1, get("day")] as Parts,
    // Wall-clock time in the zone, written as if it were UTC.
    wall: Date.UTC(
      get("year"),
      get("month") - 1,
      get("day"),
      get("hour") % 24,
      get("minute"),
      get("second"),
    ),
  };
}

function zonedTime(
  [year, month, day]: Parts,
  hour: number,
  minute: number,
  timeZone: string | undefined,
) {
  const wall = Date.UTC(year, month, day, hour, minute);
  const offset = (epoch: number) =>
    zoneParts(epoch, timeZone).wall - Math.floor(epoch / 1000) * 1000;
  const guess = wall - offset(wall);
  return wall - offset(guess);
}

/**
 * Reads the reset time from a Claude usage-limit banner, such as
 * "resets 5:40pm (Europe/Amsterdam)" or "resets Dec 3, 9am (Europe/Amsterdam)".
 * Times without a date resolve to their first occurrence after `since`.
 */
export function claudeLimitResetAt(text: string, since: number): number | null {
  const match = text.match(resetPattern);
  if (!match) return null;
  const [, monthName, day, hours, minutes = "0", meridiem, zone] = match;
  const hour =
    (Number(hours) % 12) + (meridiem?.toLowerCase() === "p" ? 12 : 0);
  const minute = Number(minutes);
  const month = monthName ? months.indexOf(monthName.toLowerCase()) : -1;
  if (Number(hours) > 12 || minute > 59 || (monthName && month < 0))
    return null;
  let timeZone = zone?.trim() || undefined;
  try {
    zoneParts(since, timeZone);
  } catch {
    timeZone = undefined;
  }
  const [year, todayMonth, today] = zoneParts(since, timeZone).date;
  const day1 = day ? Number(day) : today;
  const date: Parts = [year, month < 0 ? todayMonth : month, day1];
  let reset = zonedTime(date, hour, minute, timeZone);
  if (reset <= since) {
    // A dated reset that looks past belongs to next year; an undated one to tomorrow.
    if (month >= 0 && since - reset > 86_400_000)
      reset = zonedTime([year + 1, month, day1], hour, minute, timeZone);
    else if (month < 0)
      reset = zonedTime([year, todayMonth, today + 1], hour, minute, timeZone);
  }
  return reset;
}
