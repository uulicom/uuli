// Two list items that are the same job. `nearItem` (any day, same person) offers "Same as ...?
// Join / Keep both", and a note and a Listed line of one answer are one item (`sameInTurn` in
// `noted.ts`). Across the list, meaning never joins on its own: "Book a hotel in Porto" scores
// over three real matches against "Book flights to Porto".
import { pair, type FloorTable } from './table.ts';

export default {
  table: 'same-item',
  a: "a new item's title",
  b: "an open item's title",
  compare: 'passage',
  pairs: [
    pair('si-again-1', 'again', 'Renew car insurance', 'Sort out the car insurance renewal'),
    pair(
      'si-again-2',
      'again',
      'Call the plumber about the leak',
      'Ring a plumber for the kitchen leak'
    ),
    pair(
      'si-again-3',
      'again',
      'Send Hollis the signed contract',
      'Email the signed contract to Hollis'
    ),
    pair('si-again-4', 'again', 'Buy a birthday present for Juno', "Get Juno's birthday gift"),
    pair('si-again-5', 'again', 'Book flights to Porto', 'Book the Porto flights'),
    pair('si-lang-fr', 'language', "Renouveler l'assurance auto", 'Renew car insurance'),
    pair(
      'si-lang-es',
      'language',
      'Llamar al fontanero por la fuga',
      'Call the plumber about the leak'
    ),
    pair(
      'si-lang-pt',
      'language',
      'Comprar presente de aniversário para a Juno',
      'Buy a birthday present for Juno'
    ),
    pair('si-lang-zh', 'language', '预订去波尔图的机票', 'Book flights to Porto'),
    pair('si-typo-1', 'typo', 'renew car insurnce', 'Renew car insurance'),
    pair('si-typo-2', 'typo', 'send hollis contract (signed!!)', 'Send Hollis the signed contract'),
    pair('si-typo-3', 'typo', 'pay counsil tax', 'Pay the council tax'),
    pair(
      'si-person-1',
      'same-person',
      'Call Hector about the deposit',
      "Call Hector about Saturday's match"
    ),
    pair(
      'si-person-2',
      'same-person',
      'Send Hollis the signed contract',
      'Send Hollis the photos from the trip'
    ),
    pair(
      'si-person-3',
      'same-person',
      'Pick up Juno from football',
      'Buy a birthday present for Juno'
    ),
    pair(
      'si-person-4',
      'same-person',
      'Ask Mags about the spare room',
      'Ask Mags for the lasagne recipe'
    ),
    pair('si-near-1', 'near-miss', 'Pay the water bill', 'Pay the electricity bill'),
    pair('si-near-2', 'near-miss', 'Book flights to Porto', 'Book a hotel in Porto'),
    pair('si-near-3', 'near-miss', 'Renew car insurance', 'Renew home insurance'),
    pair(
      'si-near-4',
      'near-miss',
      'Call the plumber about the leak',
      'Call the electrician about the fuse box'
    )
  ],
  floors: [
    {
      name: 'SAME_ITEM',
      file: 'watch/keepers.ts',
      value: 0.87,
      does: 'offers "Same as ...?" with Join; in one answer, a note and its Listed line are one task',
      recorded: {
        missed: ['si-lang-fr', 'si-lang-es', 'si-lang-pt', 'si-lang-zh', 'si-typo-3'],
        passed: ['si-near-2', 'si-near-3']
      }
    }
  ]
} satisfies FloorTable;
