// Where the person is: the Mac's own time zone,
// the country it is in, and that country's money. The time zone moves when they travel, so
// noting it each day shows where home is (the zone seen on most days) and when they are away
// from it: in India, a price is in rupees; back home, in dollars. Read on the Mac, from the
// system's own zone table; nothing is looked up anywhere else.
// A person's zone is only what the user set for them on a card, by their id (`person-zones`),
// never guessed; it puts a time said on their own clock on the user's (`wallTimeIn`).
// docs/decisions/2026-12-09_the-sorter-gives-the-day-and-the-mac-checks-it.md
import { readFileSync } from 'node:fs';
import { dayOf, inZone, isDay } from '@uuli/contract';
import { memory } from '@uuli/memory';

/** The zone table every Mac and Linux keeps: a zone's country. */
const ZONE_TABLES = ['/usr/share/zoneinfo/zone.tab', '/usr/share/zoneinfo/zone1970.tab'];

let zoneCountries: Map<string, string> | null = null;

/** A time zone's country code ("Asia/Kolkata" is IN), from the system's table. */
export function zoneCountry(zone: string): string | null {
  if (!zoneCountries) {
    zoneCountries = new Map();
    for (const file of ZONE_TABLES) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n')) {
        if (!line || line.startsWith('#')) continue;
        const [codes, , name] = line.split('\t');
        if (name && codes && !zoneCountries.has(name)) zoneCountries.set(name, codes.split(',')[0]);
      }
    }
  }
  return zoneCountries.get(zone) ?? null;
}

/** Each country's money, for the countries people most often live in or travel to. */
const MONEY: Record<string, string> = {
  US: 'USD',
  CA: 'CAD',
  MX: 'MXN',
  BR: 'BRL',
  AR: 'ARS',
  CL: 'CLP',
  CO: 'COP',
  PE: 'PEN',
  GB: 'GBP',
  IE: 'EUR',
  FR: 'EUR',
  DE: 'EUR',
  ES: 'EUR',
  PT: 'EUR',
  IT: 'EUR',
  NL: 'EUR',
  BE: 'EUR',
  AT: 'EUR',
  FI: 'EUR',
  GR: 'EUR',
  LU: 'EUR',
  SK: 'EUR',
  SI: 'EUR',
  EE: 'EUR',
  LV: 'EUR',
  LT: 'EUR',
  HR: 'EUR',
  MT: 'EUR',
  CY: 'EUR',
  CH: 'CHF',
  SE: 'SEK',
  NO: 'NOK',
  DK: 'DKK',
  IS: 'ISK',
  PL: 'PLN',
  CZ: 'CZK',
  HU: 'HUF',
  RO: 'RON',
  BG: 'BGN',
  UA: 'UAH',
  TR: 'TRY',
  IL: 'ILS',
  AE: 'AED',
  SA: 'SAR',
  QA: 'QAR',
  EG: 'EGP',
  MA: 'MAD',
  NG: 'NGN',
  KE: 'KES',
  ZA: 'ZAR',
  IN: 'INR',
  PK: 'PKR',
  BD: 'BDT',
  LK: 'LKR',
  NP: 'NPR',
  CN: 'CNY',
  HK: 'HKD',
  TW: 'TWD',
  JP: 'JPY',
  KR: 'KRW',
  SG: 'SGD',
  MY: 'MYR',
  TH: 'THB',
  VN: 'VND',
  ID: 'IDR',
  PH: 'PHP',
  AU: 'AUD',
  NZ: 'NZD',
  RU: 'RUB'
};

/** A country's money, or null when Uuli does not know it. */
export function moneyOf(country: string | null | undefined): string | null {
  return country ? (MONEY[country.toUpperCase()] ?? null) : null;
}

/** A country's name in English ("IN" is India), from the runtime's own names. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** The zone's city as people say it: "America/Los_Angeles" is Los Angeles. */
export function zoneCity(zone: string): string {
  // IANA's fixed-offset Etc names use the POSIX sign, opposite to a clock offset.
  const fixed = /^Etc\/GMT([+-])(\d{1,2})$/.exec(zone);
  if (fixed) return 'UTC' + (fixed[1] === '+' ? '-' : '+') + fixed[2];
  return (zone.split('/').pop() ?? zone).replace(/_/g, ' ');
}

export interface WhereNow {
  zone: string;
  city: string;
  country: string | null;
  countryName: string | null;
  money: string | null;
  /** The zone seen on most days, once there are three days to go on; else this one. */
  homeZone: string;
  homeCountry: string | null;
  homeMoney: string | null;
  away: boolean;
}

/** The days each zone was seen, kept in the `zones-seen` setting, at most 180 days. */
type ZonesSeen = Record<string, string[]>;

/** This Mac's time zone now (a test may pass one). */
export function zoneNow(): string {
  return process.env.UULI_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Notes today's zone, once a day per zone. Called by each run and the sweep. */
export async function noteZone(now = new Date(), zone = zoneNow()): Promise<void> {
  const mem = await memory();
  const seen = (await mem.getSetting<ZonesSeen>('zones-seen')) ?? {};
  const day = dayOf(now);
  if (seen[zone]?.includes(day)) return;
  seen[zone] = [...(seen[zone] ?? []), day].slice(-180);
  await mem.setSetting('zones-seen', seen);
}

// ---------------------------------------------------------------------------------------------
// Where someone else is: a time zone the user set for a person, by the person's id. Nothing
// guesses it from a country, a number or a city; with none set, Uuli asks on the item's card.

/** People's time zones as the user set them, by thing id (`e:...`), in the `person-zones` setting. */
type PersonZones = Record<string, string>;

/** Whether `zone` is a time zone this runtime knows ("America/New_York"), by the one date home. */
export function isZone(zone: unknown): zone is string {
  return typeof zone === 'string' && !!zone.trim() && inZone('2026-01-01', 12, 0, zone) !== null;
}

/** The time zone the user set for a person, or null when they have not said. */
export async function personZone(person: string): Promise<string | null> {
  const zones = (await (await memory()).getSetting<PersonZones>('person-zones')) ?? {};
  return isZone(zones[person]) ? zones[person] : null;
}

/** Keeps the time zone the user gave for a person. Refuses a zone the runtime does not know. */
export async function setPersonZone(person: string, zone: string): Promise<boolean> {
  if (!person.startsWith('e:') || !isZone(zone)) return false;
  const mem = await memory();
  const zones = (await mem.getSetting<PersonZones>('person-zones')) ?? {};
  await mem.setSetting('person-zones', { ...zones, [person]: zone });
  return true;
}

/**
 * The instant a clock time names in a zone: `wall` is a date and time with no zone
 * (YYYY-MM-DDTHH:MM), as that zone's clock shows it. Null when `wall` is not that shape.
 */
export function wallTimeIn(wall: string, zone: string): Date | null {
  const [day, time] = wall.split('T');
  const [h, m] = (time ?? '').split(':').map(Number);
  if (!isDay(day) || time?.length !== 5 || !Number.isInteger(h) || !Number.isInteger(m))
    return null;
  return inZone(day, h, m, zone);
}

/** Where they are now, and whether that is away from home. */
export async function whereNow(now = new Date(), zone = zoneNow()): Promise<WhereNow> {
  const mem = await memory();
  const seen = (await mem.getSetting<ZonesSeen>('zones-seen')) ?? {};
  const [top] = Object.entries(seen).sort((a, b) => b[1].length - a[1].length);
  const homeZone = top && top[1].length >= 3 ? top[0] : zone;
  const country = zoneCountry(zone);
  const homeCountry = zoneCountry(homeZone);
  void now;
  return {
    zone,
    city: zoneCity(zone),
    country,
    countryName: country ? countryName(country) : null,
    money: moneyOf(country),
    homeZone,
    homeCountry,
    homeMoney: moneyOf(homeCountry),
    // Away means another country, not the next zone over at home.
    away: homeZone !== zone && (!country || !homeCountry || country !== homeCountry)
  };
}
