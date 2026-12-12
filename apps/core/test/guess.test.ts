import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUESS_MARK, markGuess } from '../src/lib/server/picture/guess.ts';
import type { Standing } from '../src/lib/server/picture/types.ts';

// Every standing, so a new one fails the type check here until it says whether it is a guess.
const IS_GUESS: Record<Standing, boolean> = {
  said: false,
  confirmed: false,
  sure: true,
  heard: true
};

const TEXT = 'Evenings are for family';

for (const [standing, guess] of Object.entries(IS_GUESS) as [Standing, boolean][]) {
  test(`a ${standing} line ${guess ? "is marked as Uuli's guess" : "reads in the user's own words"}`, () => {
    assert.equal(markGuess({ text: TEXT, standing }), guess ? `${TEXT} ${GUESS_MARK}` : TEXT);
  });
}
