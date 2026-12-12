import type { FaceSource, PeopleData, Person } from './types.ts';

/**
 * A made-up person's people, for designing and checking the page without
 * anyone's real family. Every name is invented, and every face is drawn here
 * from dots in the four bands: no photograph of anyone is involved.
 */
const P = (
  id: string,
  name: string,
  photos: number,
  first: string,
  last: string,
  together: [string, number][]
): Person => ({
  id,
  name,
  photos,
  first,
  last,
  together: together.map(([other, n]) => ({ id: other, photos: n }))
});

export const FIXTURE_PEOPLE: Person[] = [
  P('mara', 'Mara Lindqvist', 1180, '2016-05-14', '2026-11-02', [
    ['otis', 402],
    ['juniper', 371],
    ['pim', 64],
    ['teodor', 58],
    ['ines', 22]
  ]),
  P('otis', 'Otis', 612, '2019-03-08', '2026-11-10', [
    ['mara', 402],
    ['juniper', 318],
    ['pim', 51],
    ['teodor', 40]
  ]),
  P('juniper', 'Juniper', 540, '2021-09-21', '2026-11-10', [
    ['mara', 371],
    ['otis', 318],
    ['pim', 37],
    ['teodor', 29]
  ]),
  P('teodor', 'Teodor Vale', 214, '2016-12-24', '2026-08-17', [
    ['mara', 58],
    ['otis', 40],
    ['juniper', 29],
    ['sunniva', 12]
  ]),
  P('ines', 'Ines Okafor', 131, '2017-06-03', '2026-07-30', [
    ['mara', 22],
    ['callum', 19],
    ['bao', 4]
  ]),
  P('pim', 'Pim', 96, '2022-02-11', '2026-10-28', [
    ['mara', 64],
    ['otis', 51],
    ['juniper', 37]
  ]),
  P('callum', 'Callum Reyes', 58, '2018-10-19', '2025-12-13', [
    ['ines', 19],
    ['bao', 6]
  ]),
  P('sunniva', 'Sunniva Hart', 23, '2016-12-24', '2024-12-25', [['teodor', 12]]),
  P('bao', 'Bao Tran', 9, '2023-04-02', '2025-09-18', [
    ['callum', 6],
    ['ines', 4]
  ]),
  P('elke', 'Elke Morrow', 1, '2024-06-15', '2024-06-15', [])
];

/** The same people after the owner has said who some of them are. */
export const FIXTURE_KNOWN: Record<string, Pick<Person, 'relationship' | 'note'>> = {
  mara: { relationship: 'partner' },
  otis: { relationship: 'child' },
  juniper: { relationship: 'child', note: 'Goes by June.' },
  teodor: { relationship: 'parent' },
  ines: { relationship: 'friend' },
  pim: { relationship: 'pet' },
  callum: { relationship: 'colleague' }
};

const MORE_NAMES = [
  'Anselm Ferro',
  'Briar Quist',
  'Cosima Wren',
  'Dov Halloran',
  'Esme Tak',
  'Florian Abara',
  'Greta Solheim',
  'Hollis Marr',
  'Idris Vance',
  'Jory Pell',
  'Kaia Nowak',
  'Leif Okoro',
  'Maren Sato',
  'Nico Amari'
];

/** The fixture, with `known` relationships filled in and stretched to `count` people. */
export function fixturePeople(count = FIXTURE_PEOPLE.length, known = false): PeopleData {
  const people = FIXTURE_PEOPLE.map((p) => ({ ...p, ...(known ? FIXTURE_KNOWN[p.id] : {}) }));
  for (let i = 0; people.length < count && i < MORE_NAMES.length; i++) {
    const photos = Math.max(1, Math.round(44 / (1 + i * 0.7)));
    const with_ = people[3 + ((i * 3) % 6)];
    people.push(
      P(`more-${i}`, MORE_NAMES[i], photos, `${2017 + (i % 8)}-03-01`, '2026-05-01', [
        [with_.id, Math.max(1, Math.round(photos / 3))]
      ])
    );
  }
  people.sort((x, y) => y.photos - x.photos);
  return { access: 'ok', people: people.slice(0, count), shareNames: false };
}

// ---- The faces. Dots in the four bands, in the shape of a head and shoulders. ----

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text: string): number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

const cache = new Map<string, string>();

/** A drawn portrait for a fixture person, as an image address. The colours are read from the tokens. */
export const fixtureFace: FaceSource = (person) => {
  const had = cache.get(person.id);
  if (had) return had;
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const bands = [1, 2, 3, 4].map((n) => token(`--color-band-${n}`));
  const ground = token('--color-surface-sunken');
  const ink = token('--color-content-primary');
  const rnd = random(hash(person.id));
  const pet = person.id === 'pim';

  // The bands run down the figure like strata, starting at a different one for each person.
  const turn = Math.floor(rnd() * 4);
  const band = (y: number) => bands[(turn + Math.max(0, Math.min(3, Math.floor(y * 4)))) % 4];

  const headY = 106 + rnd() * 10;
  const headRx = 37 + rnd() * 8;
  const headRy = 45 + rnd() * 8;
  const hair = rnd();
  const shoulder = 84 + rnd() * 20;
  type Shape = { cx: number; cy: number; rx: number; ry: number };
  const shapes: Shape[] = [{ cx: 128, cy: headY, rx: headRx, ry: headRy }];
  if (pet) {
    shapes.push({ cx: 128 - headRx * 0.72, cy: headY - headRy * 0.9, rx: 15, ry: 24 });
    shapes.push({ cx: 128 + headRx * 0.72, cy: headY - headRy * 0.9, rx: 15, ry: 24 });
    shapes.push({ cx: 128, cy: 262, rx: 62, ry: 84 });
  } else {
    // Hair: a cap, and for some a fall of it beside the face.
    shapes.push({
      cx: 128,
      cy: headY - headRy * 0.42,
      rx: headRx + 5 + hair * 8,
      ry: headRy * 0.72
    });
    if (hair > 0.55) shapes.push({ cx: 128, cy: headY + 14, rx: headRx + 12, ry: headRy + 18 });
    shapes.push({ cx: 128, cy: headY + headRy + 8, rx: 17, ry: 20 });
    shapes.push({ cx: 128, cy: 268, rx: shoulder, ry: 78 });
  }
  const inside = (x: number, y: number) =>
    shapes.some((s) => ((x - s.cx) / s.rx) ** 2 + ((y - s.cy) / s.ry) ** 2 <= 1);

  let dots = '';
  let made = 0;
  for (let tries = 0; made < 560 && tries < 9000; tries++) {
    const x = 16 + rnd() * 224;
    const y = 30 + rnd() * 226;
    if (!inside(x, y)) continue;
    made++;
    const depth = (y - 40) / 216 + (rnd() - 0.5) * 0.3;
    const hot = rnd() < 0.08;
    dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(1.3 + rnd() * 2.9).toFixed(1)}" fill="${hot ? ink : band(depth)}" opacity="${(0.45 + rnd() * 0.55).toFixed(2)}"/>`;
  }
  const soft = shapes
    .map((s) => `<ellipse cx="${s.cx}" cy="${s.cy}" rx="${s.rx}" ry="${s.ry}" fill="url(#b)"/>`)
    .join('');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">` +
    `<defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1">` +
    [0, 1, 2, 3]
      .map((i) => `<stop offset="${0.1 + i * 0.27}" stop-color="${bands[(turn + i) % 4]}"/>`)
      .join('') +
    `</linearGradient><radialGradient id="g" cx="0.5" cy="0.55" r="0.6">` +
    `<stop offset="0" stop-color="${bands[(turn + 1) % 4]}" stop-opacity="0.3"/>` +
    `<stop offset="1" stop-color="${ground}" stop-opacity="0"/></radialGradient>` +
    `<filter id="f" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="7"/></filter></defs>` +
    `<rect width="256" height="256" fill="${ground}"/><rect width="256" height="256" fill="url(#g)"/>` +
    `<g filter="url(#f)" opacity="0.42">${soft}</g>${dots}</svg>`;
  const uri = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  cache.set(person.id, uri);
  return uri;
};
