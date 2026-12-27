export const packingStarter = {
  icon: 'list',
  name: 'A weekend packing list',
  hint: 'Check things off as you go',
  text: 'Make a packing list I can check off for a weekend by the lake. Show what’s left to pack. Let me try it here in chat.'
} as const;
// Each starter is editable. Keep personal context and tool grants out of the examples.
export const starters = {
  make: [
    {
      icon: 'people',
      name: 'A family poll',
      hint: 'Try voting right here',
      text: 'Make an interactive poll for my family. Come up with a fun question about starting a new tradition. Let me try voting and change my vote in the preview. Keep it in this chat.'
    },
    packingStarter,
    {
      icon: 'calendar',
      name: 'A dinner invitation',
      hint: 'Try a printable design',
      text: 'Design a printable invitation for a backyard dinner under the stars. Leave space for the time and place. Show the design here in chat.'
    }
  ],
  team: [
    {
      icon: 'layers',
      name: 'A trip planner',
      hint: 'Build a first version, then review it',
      text: 'Build a weekend trip planner with a map-free itinerary and a shared budget calculator. Propose a team handoff in a new working copy. Have one agent build it and another check the calculations and the layout. Keep everything local.'
    },
    {
      icon: 'app',
      name: 'A website for a new idea',
      hint: 'Take a concept through design, build and review',
      text: 'Propose a team to write, build and review a small website for a neighborhood book exchange. Use a new working copy. Include a way to browse sample books. Keep it local.'
    }
  ]
} as const;
