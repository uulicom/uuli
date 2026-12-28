// New fictional archives. Each row has a source, designated evidence, competing record and question.
// Keep them separate from the original questions used to develop the retrieval policy.
export const histories = [
  {
    name: 'Kitchen cooperative',
    facts: [
      [
        'mail',
        'Revised handover for the shared kitchen. Collect the fob from the baker next door after 5 p.m.',
        'Our original plan was to get the kitchen fob at reception by 4 p.m.',
        'Where do I get access to our cooking space after work?'
      ],
      [
        'message',
        'I put the cake boxes on the top shelf over the walk-in fridge.',
        'I left the cake stands on the counter by the till.',
        'Where did the packaging for the desserts end up?'
      ],
      [
        'doc',
        'Batch 91. The jam would not set because the apricots were overripe. Add pectin on the next attempt.',
        'Marmalade test 19 came out bitter after we left the peel in.',
        'Why did the stone fruit preserve stay runny?'
      ],
      [
        'message',
        'No habrá reparto el jueves. El proveedor traerá la harina el viernes por la mañana.',
        'Thursday is fine for the sugar and vanilla delivery.',
        'When should I expect the flour shipment?'
      ],
      [
        'mail',
        'Please send the statement for invoice KV-812 to accounts before the end of August.',
        'We can leave KV-821 until October.',
        'When is the KV-812 statement due?'
      ],
      [
        'doc',
        'The June street fair took in 480 from food sales. Keep 60 aside for the stall fee.',
        'Our July picnic had proceeds of 460 after the venue took 50.',
        'How much should we reserve for the June street fair stall?'
      ]
    ],
    absent: ['Who installed the kitchen fridge?', 'Which company insured our street fair stall?']
  },
  {
    name: 'Field research',
    facts: [
      [
        'doc',
        'The acoustic logger in the south marsh failed. A reed was brushing against its microphone all night.',
        'A flat battery silenced the north marsh logger before midnight.',
        'What ruined the overnight sound samples at the southern wetland?'
      ],
      [
        'mail',
        'Use the footbridge upstream of the boathouse. The ford is impassable after the rain.',
        'The team can cross at the ford if the river is low.',
        'How should we get across the water in wet conditions?'
      ],
      [
        'message',
        'Die Proben vom Dienstag liegen im zweiten Gefrierfach unter den Kühlakkus.',
        'Monday’s samples are in the cold room on tray seven.',
        'Where did we put Tuesday’s specimens?'
      ],
      [
        'doc',
        'Anonymisation: round coordinates to the nearest ten kilometres before posting nest records.',
        'For internal bird census work we keep locations to the nearest metre.',
        'What location precision protects the breeding sites in our public data?'
      ],
      [
        'mail',
        'The corrected permit for Gull Island allows eight visitors per boat.',
        'First draft for Gull Island limited visitors to six per boat.',
        'How many visitors per boat does the Gull Island permit allow?'
      ],
      [
        'message',
        'I logged the otter sighting under survey OT-478.',
        'I used OT-487 for yesterday’s heron.',
        'Which animal was in survey OT-478?'
      ]
    ],
    absent: ['Who signed the Gull Island permit?', 'How much did we pay for the marsh logger?']
  },
  {
    name: 'Touring theatre',
    facts: [
      [
        'message',
        'Our soprano cannot hear the piano from the wings. Let her take her cue from the amber light instead.',
        'The drummer wants to hear more of the piano in his monitor.',
        'What signal tells the lead singer when to enter?'
      ],
      [
        'doc',
        'Costume repair list. Stitch a concealed pocket into the blue waistcoat for the transmitter.',
        'The blue overcoat needs a new zip and the lining shortened.',
        'Where will the wireless microphone pack be hidden?'
      ],
      [
        'mail',
        'Les décors doivent passer par la cour arrière, car le monte-charge est trop étroit.',
        'Musicians can use the lift for smaller cases.',
        'Why do the sets need to come in through the back yard?'
      ],
      [
        'message',
        'Leaving the fake snow out of the matinee because clearing it would delay the evening show.',
        'The smoke machine was removed after the alarm test.',
        'Why are we dropping the winter effect from the afternoon performance?'
      ],
      [
        'mail',
        'The revised curtain time for the Elm Theatre is 7:45. Doors open at seven.',
        'Original Elm Theatre curtain time was 7:30.',
        'What is the revised Elm Theatre curtain time?'
      ],
      [
        'doc',
        'The touring van is booked under rental VN-324 for nine days.',
        'Rental VN-342 covers the lighting truck for twelve days.',
        'How long is van rental VN-324?'
      ]
    ],
    absent: ['What is the Elm Theatre seating capacity?', 'Who painted the scenery?']
  },
  {
    name: 'Software maintenance',
    facts: [
      [
        'commit',
        'Keep the upload cursor until object storage acknowledges the final part. A premature checkpoint had caused truncated exports.',
        'Trim the upload progress bar to fit narrow screens.',
        'Why were downloaded archives missing their last few bytes?'
      ],
      [
        'doc',
        'Our decision to deploy in two regions was driven by the residency clause in the civic contract.',
        'Read replicas are a response to slow reporting queries.',
        'Which customer obligation led to geographic separation of our infrastructure?'
      ],
      [
        'mail',
        'Los registros de depuración se conservan siete días y luego se borran automáticamente.',
        'The accounting audit log is retained for five years.',
        'When does troubleshooting output get purged?'
      ],
      [
        'message',
        'Please ask the on-call release engineer before switching the mobile beta flag.',
        'Design signs off the public changelog after testing.',
        'Whose permission do I need to enable the phone preview?'
      ],
      [
        'commit',
        'Fix RT-662 by restoring the timezone offset on import.',
        'Fix RT-626 by clearing stale browser state.',
        'What was the fix for RT-662?'
      ],
      [
        'doc',
        'Updated rollback procedure for Gateway: switch the proxy target to the last stable pool.',
        'Original Gateway rollback procedure: restore the virtual machine image.',
        'What is the current Gateway rollback procedure?'
      ]
    ],
    absent: [
      'What was the release engineer’s personal phone number?',
      'What is the contract number for the civic project?'
    ]
  },
  {
    name: 'Household and travel',
    facts: [
      [
        'mail',
        'The overnight ferry fare includes a berth but breakfast is sold separately on board.',
        'Our return train ticket comes with coffee and a pastry.',
        'Do I need to pay extra for a morning meal on the boat?'
      ],
      [
        'message',
        'Spare batteries for the torch are in the biscuit jar on top of the wardrobe.',
        'The camera charger is inside the desk drawer.',
        'Where are the replacement cells for the flashlight?'
      ],
      [
        'doc',
        'La bicicleta se quedó en la consigna junto a la salida norte de la estación.',
        'We left the luggage at the hotel by the station.',
        'Where did we stash the bike?'
      ],
      [
        'message',
        'I promised to water the balcony herbs every other evening while the neighbours are away.',
        'The indoor plants need water just once a week.',
        'How often did I agree to look after the neighbours’ outdoor pots?'
      ],
      [
        'mail',
        'Updated check-in for Pine Lodge starts at 16:30.',
        'Original Pine Lodge check-in was 14:00.',
        'When can I check in at Pine Lodge now?'
      ],
      [
        'doc',
        'The replacement vacuum bag fits model VC-586.',
        'The filter fits model VC-568.',
        'Which accessory fits VC-586?'
      ]
    ],
    absent: ['What is the cabin number on the ferry?', 'What is the Wi-Fi password at Pine Lodge?']
  },
  {
    name: 'Community workshop',
    facts: [
      [
        'doc',
        'The wooden stool wobbles because the rear left leg is three millimetres short.',
        'The kitchen bench creaks because the joints are loose.',
        'What makes that little seat rock on a level floor?'
      ],
      [
        'message',
        'Please leave the donated laptops in the locked cupboard behind the print room.',
        'Chargers for the volunteer phones are on the open shelf.',
        'Where should secondhand computers go for safekeeping?'
      ],
      [
        'mail',
        'Le cours de soudure a été annulé car la ventilation est en panne.',
        'Pottery class was cancelled after the instructor moved away.',
        'Why did the welding lesson get called off?'
      ],
      [
        'commit',
        'Send a reminder two days before each tool loan expires. The change should cut late returns.',
        'Send a receipt immediately after a member pays the annual fee.',
        'How far in advance do borrowers get a nudge to bring equipment back?'
      ],
      [
        'mail',
        'Final plan for the repair cafe: use the parish hall on Wednesday.',
        'First plan for the repair cafe: reserve the school gym on Monday.',
        'Where is the repair cafe taking place under the final plan?'
      ],
      [
        'doc',
        'Safety inspection WX-123 covered the drill press.',
        'Safety inspection WX-132 covered the belt sander.',
        'What did inspection WX-123 cover?'
      ]
    ],
    absent: ['Who built the wooden stool?', 'How many laptops were donated?']
  }
];
