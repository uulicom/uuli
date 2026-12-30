// Each question has one designated answer-bearing record. Contradictions use explicit revisions.
export const sets = [
  [
    'The spare key to the pottery studio is inside a red tea tin behind the kiln.',
    'The pottery studio has a new keypad. Visitors should use the side door.',
    'I put the spare garage key under the yellow watering can.',
    'Where is the spare key to the pottery studio?',
    'Where did we stash the backup for getting into ceramics class?',
    'Where was the extra key for the pottery studio rather than the garage?',
    '¿Dónde guardamos la llave de repuesto del taller de cerámica?'
  ],
  [
    'Final update for the Cedar wedding: the ceremony moved to Sunday at eleven in the greenhouse.',
    'First plan for the Cedar wedding: Saturday at noon in the chapel.',
    'Cedar wedding photos are ready. Sunday dinner was wonderful.',
    'What is the final time for the Cedar wedding ceremony?',
    'When are they exchanging vows among the plants?',
    'Where is the Cedar wedding happening after the change from the chapel?',
    'À quelle heure aura lieu la cérémonie du mariage Cedar après le changement ?'
  ],
  [
    'For the Larkspur launch we chose SQLite because the kiosk has no internet connection.',
    'Larkspur launch checklist: order paper and check the printer.',
    'For the Rose kiosk we chose Postgres because the team needs concurrent writes.',
    'Why did we choose SQLite for Larkspur?',
    'What made us pick an embedded database for the offline terminal?',
    'Which database did the Larkspur kiosk get instead of the one at Rose?',
    'Warum wurde SQLite für den Larkspur-Kiosk gewählt?'
  ],
  [
    'Rosa paid for the train tickets to Glenvale. I promised to transfer her 64 pounds by Tuesday.',
    'I already paid Rosa back for the Glenvale hotel.',
    'Rosa booked train tickets to Weston for 38 pounds.',
    'How much do I owe Rosa for the Glenvale train tickets?',
    'What do I still need to reimburse for the rail journey?',
    'How much did I promise Rosa for Glenvale travel excluding accommodation?',
    '¿Cuánto debo devolverle a Rosa por los billetes de tren a Glenvale?'
  ],
  [
    'The final fix for bug GX-4821 was to invalidate the session cache after changing a password.',
    'I thought GX-4821 was a clock skew problem. That theory failed in staging.',
    'We fixed GX-4820 by resetting the browser cookie.',
    'What fixed GX-4821?',
    'Why did the old login survive a credential reset and how did we resolve it?',
    'What was the real fix for GX-4821 after clock skew was ruled out?',
    'Quel correctif a résolu le problème GX-4821 ?'
  ],
  [
    'Nora asked for the conference slides as an accessible PDF with captions for every chart.',
    'Nora shared last year’s conference slides as a PowerPoint deck.',
    'Luis wants the conference slides as editable source files.',
    'Which format does Nora want for the conference slides?',
    'How should I prepare the presentation for people who cannot see the graphs?',
    'Which file did Nora request this year instead of the old slide deck?',
    'In welchem Format möchte Nora die Vortragsfolien erhalten?'
  ],
  [
    'The refund for order TQ791 was rejected because the return label had expired.',
    'The refund for order TQ719 was accepted and should arrive on Monday.',
    'Support asked if I still needed the return label for TQ791.',
    'Why was the refund for TQ791 rejected?',
    'What had gone out of date when I tried to get my money back?',
    'Which issue blocked TQ791 rather than the accepted TQ719?',
    '¿Por qué rechazaron el reembolso del pedido TQ791?'
  ],
  [
    'Mira cannot eat sesame. For the picnic pack her lemon rice in a separate box.',
    'Mira offered to bring sesame crackers for the others.',
    'Ellis needs a peanut-free lunch for the picnic.',
    'What should I pack for Mira at the picnic?',
    'Which dish needs to be kept apart because of a seed allergy?',
    'What food does Mira need to avoid at the picnic, as opposed to Ellis?',
    'Que dois-je préparer pour Mira pour le pique-nique ?'
  ],
  [
    'I promised Jules I would review the Harbor payroll changes before Thursday afternoon.',
    'Jules promised me a review of the Harbor landing page by Friday.',
    'My payroll reminder for Harbor is to submit my hours on Wednesday.',
    'What did I promise Jules about the Harbor payroll changes?',
    'Which compensation edits am I supposed to check before the end of the week?',
    'What review do I owe Jules instead of the one Jules owes me?',
    'Was habe ich Jules wegen der Änderungen an der Lohnabrechnung versprochen?'
  ],
  [
    'The library volunteer rota moved from the shared spreadsheet to the noticeboard beside the lift.',
    'The library volunteer rota used to be on a shared spreadsheet in the staff folder.',
    'The swimming club put its volunteer rota on the website.',
    'Where did the library volunteer rota move?',
    'Where can helpers check their shifts next to the elevator?',
    'Where is the library rota now that the spreadsheet is obsolete?',
    '¿Dónde está ahora el horario de los voluntarios de la biblioteca?'
  ],
  [
    'The approved budget for the Blue Meadow mural is 3800 euros including scaffolding.',
    'The first Blue Meadow mural estimate was 5200 euros without scaffolding.',
    'The Blue Meadow garden budget was approved at 1800 euros.',
    'What is the approved Blue Meadow mural budget?',
    'How much was signed off for the wall painting including the platforms?',
    'What budget replaced the 5200 euro estimate for the Blue Meadow mural?',
    'Quel budget a été approuvé pour la fresque Blue Meadow ?'
  ],
  [
    'The aquarium filter makes a rattling sound when air gets trapped in the pump. Tilt it slightly.',
    'The aquarium heater clicks at night when the temperature drops.',
    'The pond filter needs a fresh cartridge every spring.',
    'How do I stop the aquarium filter rattling?',
    'What should I do about the noisy bubbles in the fish tank motor?',
    'What fixes the aquarium rattle as opposed to the clicking heater?',
    'Wie kann ich das Rasseln des Aquariumfilters stoppen?'
  ],
  [
    'Sam confirmed that the coastal survey photos are on drive WREN in folder tide-17.',
    'Sam moved the coastal survey invoices into the accounting folder.',
    'The aerial survey photos are on drive WREN in folder sky-17.',
    'Where are the coastal survey photos stored?',
    'Where can I find the pictures from the shoreline fieldwork?',
    'Which folder has the coastal photos rather than the aerial ones on WREN?',
    '¿Dónde están guardadas las fotos del estudio de la costa?'
  ],
  [
    'For the Atlas export we need UTF-8 CSV, semicolons between columns and no header row.',
    'The Atlas import expects a comma separator and a header row.',
    'The Orion export accepts JSON or CSV.',
    'What delimiter does the Atlas CSV export require?',
    'How should fields be separated in the outgoing spreadsheet file?',
    'Does Atlas need headings when exporting instead of importing?',
    'Quel séparateur faut-il utiliser pour exporter les données Atlas ?'
  ],
  [
    'The new collection point for the Oak Ridge parcel is locker 42 at the west station entrance.',
    'Oak Ridge parcel collection was originally set for locker 24 at the east entrance.',
    'The Oak Ridge parcel was dispatched on Tuesday.',
    'Where is the new Oak Ridge parcel collection point?',
    'Which numbered compartment holds my package at the railway stop?',
    'Which locker replaces number 24 for the Oak Ridge parcel?',
    'Wo soll ich das Paket für Oak Ridge jetzt abholen?'
  ],
  [
    'We stopped the nightly invoice sync because it duplicated charges in the billing ledger.',
    'The nightly invoice sync originally ran at two in the morning.',
    'The weekly report sync stopped because the server was offline.',
    'Why did we stop the nightly invoice sync?',
    'What caused customers to be billed twice overnight?',
    'Which reason stopped invoice sync rather than weekly reporting?',
    '¿Por qué se detuvo la sincronización nocturna de facturas?'
  ]
];
export const targets = sets.flatMap((s, i) =>
  s.slice(0, 3).map((text, j) => ({ id: 't' + i + 'x' + j, text }))
);
export const questions = sets.flatMap((s, i) =>
  s.slice(3).map((text, j) => ({
    id: 't' + i + 'x0',
    text,
    group: ['direct', 'paraphrase', 'contrast', 'translated'][j]
  }))
);

export const personaQuestions = [
  ['support team love it', 'What did the support team like?'],
  [
    'release notes draft by Friday lunchtime',
    'When did they ask me to send over the draft release notes?'
  ],
  [
    'Tidewater 2.4 release, Friday',
    'What should we monitor for an hour after Tidewater 2.4 goes live?'
  ],
  ['ferrule roadmap', 'Which release of ferrule is meant to support Deno?'],
  ['Evie left her reading book', 'Where are they dropping off the book Evie forgot?'],
  ['Mediation got moved', 'When is the rescheduled mediation?'],
  ["Evie's party at Jumpzone", 'What goes inside each party bag for Evie?'],
  ['Child maintenance from Matt', 'What was the amount for council tax?'],
  ['grab coffee beans', 'What did someone want picked up at the market?'],
  ["Leo's recital is Friday", 'How early do we need to arrive for the recital?'],
  ['moodboard v2', 'Where is the second version of the moodboard?'],
  ['Proposal for Halden Outdoor', 'How many weeks were allocated for design on Halden Outdoor?'],
  [
    'kids want to see your fish photos',
    'Which pictures do the children want to look at when they visit?'
  ],
  ['ring the nurse tomorrow', 'Who should I call about the blood test results?'],
  ['bins on Harbour Row', 'How many weeks did the bins go uncollected?'],
  ['Pension Credit phone appointment', 'Which paperwork should be ready for the pension call?'],
  ['Grifter is finally rolling', 'How many weekends before the Grifter could roll again?'],
  ['Will do. It squeaks like a gate', 'How did they describe the sound of the bike?'],
  ['October was the month of the tandem', 'How many replacement chains did the tandem need?'],
  ["Raleigh Grifter that's been in a pond", 'What model of bike ended up in the water?']
];
