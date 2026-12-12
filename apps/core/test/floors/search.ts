import { pair, type FloorTable } from './table.ts';

export default {
  table: 'search',
  a: 'an explicit lookup',
  b: 'a piece of stored evidence',
  compare: 'query',
  pairs: [
    pair(
      'sx-crate',
      'again',
      'Which crate is assigned to the Juniper exhibit?',
      'The Juniper exhibit is assigned crate C-17.'
    ),
    pair(
      'sx-rota',
      'again',
      'When do I cover the morning shift?',
      'I can work from 9 until noon on Saturday.'
    ),
    pair('sx-deck', 'again', 'Halden deck', 'Halden pitch v4.key'),
    pair(
      'sx-es',
      'language',
      '¿Dónde está la llave de repuesto?',
      'The spare key is under the blue flowerpot.'
    ),
    pair('sx-typo', 'typo', 'Junipr exibit crate', 'The Juniper exhibit is assigned crate C-17.'),
    pair(
      'sx-person',
      'same-person',
      'What did Miro pay for the kiln?',
      'Miro brought the choir music to rehearsal.'
    ),
    pair(
      'sx-near',
      'near-miss',
      'Which crate is assigned to the Juniper exhibit?',
      'Juniper wool is available in three colours.'
    ),
    pair('sx-login', 'near-miss', 'Oren Vale', 'Sign in to the customer portal'),
    pair('sx-private', 'near-miss', 'Oren Vale', 'How long does a sprained ankle take to heal?'),
    pair('sx-topic', 'near-miss', 'Oren Vale', 'Into screenshots, design, cards'),
    pair('sx-second', 'near-miss', 'Liska Marven', 'Last week in the studio')
  ],
  floors: [
    {
      name: 'FIND_MEANING',
      file: 'kept-search.ts',
      value: 0.6,
      does: 'admits a meaning-only search hit',
      recorded: { missed: ['sx-es', 'sx-typo'], passed: ['sx-near'] }
    }
  ]
} satisfies FloorTable;
