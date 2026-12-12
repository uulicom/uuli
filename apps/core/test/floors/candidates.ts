// What a correction may be about when the chat had no numbered line for it: the things nearest the
// user's words go to the AI as lines (`CANDIDATE_FLOOR`). A shortlist only: nothing binds or is
// offered as a button by meaning. An event is compared as "Title, Weekday 7 PM", an item as
// "Title, Weekday", a line as its text (`eventMeaning`, `itemMeaning`).
import { pair, type FloorTable } from './table.ts';

export default {
  table: 'candidates',
  a: "the user's correction, or the note about it, read as a question",
  b: 'an event, a list item or a line Uuli holds, as compared',
  compare: 'query',
  pairs: [
    pair('cd-again-1', 'again', 'choir is at 8 now, not 7', 'Choir rehearsal, Tuesday 7 PM'),
    pair(
      'cd-again-2',
      'again',
      'Actually the plumber is coming Wednesday, not Tuesday',
      'Plumber visit, Tuesday 9 AM'
    ),
    pair(
      'cd-again-3',
      'again',
      'I already paid the deposit for the cottage',
      'Pay the cottage deposit, Friday'
    ),
    pair(
      'cd-again-4',
      'again',
      "Bea doesn't do the school run on Mondays any more, I do",
      'Bea does the school run on Mondays.'
    ),
    pair(
      'cd-again-5',
      'again',
      'The library books go back Saturday',
      'Return library books, Thursday'
    ),
    pair(
      'cd-lang-fr',
      'language',
      "La chorale c'est à 20h maintenant, plus à 19h",
      'Choir rehearsal, Tuesday 7 PM'
    ),
    pair(
      'cd-lang-es',
      'language',
      'Ya pagué la fianza de la casa rural',
      'Pay the cottage deposit, Friday'
    ),
    pair(
      'cd-lang-de',
      'language',
      'Der Klempner kommt erst am Mittwoch',
      'Plumber visit, Tuesday 9 AM'
    ),
    pair(
      'cd-lang-it',
      'language',
      'Bea non accompagna più i bambini a scuola il lunedì',
      'Bea does the school run on Mondays.'
    ),
    pair('cd-typo-1', 'typo', "quire's at 8 now", 'Choir rehearsal, Tuesday 7 PM'),
    pair('cd-typo-2', 'typo', 'alredy payed the cotage deposit', 'Pay the cottage deposit, Friday'),
    pair(
      'cd-typo-3',
      'typo',
      'libary books due back sat not thurs',
      'Return library books, Thursday'
    ),
    pair(
      'cd-person-1',
      'same-person',
      "Bea doesn't do the school run on Mondays any more",
      "Bea's birthday drinks, Friday 6 PM"
    ),
    pair(
      'cd-person-2',
      'same-person',
      "Rufus isn't my landlord, he's the letting agent",
      'Rufus lent you a camping stove.'
    ),
    pair(
      'cd-person-3',
      'same-person',
      "Oona's flight lands at 6, not 4",
      'Oona recommended a dentist on Mill Street.'
    ),
    pair('cd-near-1', 'near-miss', 'choir is at 8 now, not 7', 'Piano lesson, Tuesday 5 PM'),
    pair(
      'cd-near-2',
      'near-miss',
      'I already paid the deposit for the cottage',
      'Pay the gas bill, Friday'
    ),
    pair(
      'cd-near-3',
      'near-miss',
      'The plumber is coming Wednesday',
      'Electrician quote, Wednesday 2 PM'
    ),
    pair(
      'cd-near-4',
      'near-miss',
      'The library books go back Saturday',
      'Book club, Saturday 11 AM'
    )
  ],
  floors: [
    {
      name: 'CANDIDATE_FLOOR',
      file: 'truth/candidates.ts',
      value: 0.55,
      does: 'gives the thing to the AI as a numbered line its note may name; nothing binds without an id',
      recorded: {
        missed: ['cd-lang-es', 'cd-lang-de', 'cd-lang-it', 'cd-typo-1'],
        passed: ['cd-person-1', 'cd-person-2', 'cd-near-2', 'cd-near-3', 'cd-near-4']
      }
    }
  ]
} satisfies FloorTable;
