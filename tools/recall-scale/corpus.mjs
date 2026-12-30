const names =
  'Alex Sam Jo Robin Mira Arjun Drew Kim Ali Nora Morgan Terry Elena Pat Devon Max Hana Liv Rio Jules Lin Iris Casey Ellis Nadia Evan Evelyn Tom Rosa Anna Kyle Owen'.split(
    ' '
  );
const colors =
  'Blue Red Green Black White Golden Yellow Silver Purple Crimson Coral Aqua Amber Indigo Violet Rust Jade Ivory Orange Pink Olive Teal Lilac Grey Brown Scarlet Ruby Copper Navy Lime Mint Turquoise'.split(
    ' '
  );
const places =
  'Harbor Ridge Cedar Cove Willow Oak Orchard Grove Pine Shore Valley Market Meadow North South Creek Hill Bridge River Beacon Birch Lake Park Town Maple Hilltop Beach Pier Bay Elm Chestnut Garden'.split(
    ' '
  );
const months =
  'January February March April May June July August September October November December'.split(
    ' '
  );
const days = 'Mon Tue Wed Thu Fri Sat Sun'.split(' ');
const times = 'morning afternoon evening lunch dinner breakfast noon midnight'.split(' ');
const actions = [
  'paid the deposit for',
  'sent an invoice for',
  'lost a receipt for',
  'approved the budget for',
  'ordered spare parts for',
  'rescheduled delivery of',
  'fixed the login error in',
  'reviewed the pull request for',
  'reverted the last update to',
  'finished testing',
  'filed a bug against',
  'made a backup of',
  'sent photos of',
  'wrote a summary of',
  'confirmed a reservation for',
  'booked a train to',
  'picked up the keys for',
  'changed the meeting about',
  'arranged a tour of',
  'called the owner of',
  'asked about the price of',
  'updated the checklist for',
  'changed the locks at',
  'cancelled the trip to',
  'shared a draft for',
  'reserved a table near',
  'signed the lease for',
  'returned the equipment for',
  'requested a refund for',
  'moved the deadline for',
  'revised the proposal for',
  'approved the design for'
];
const objects =
  'project studio school lab hall cafe library hotel museum office market house workshop store gallery centre site park kitchen farm bakery factory club hospital station warehouse yard stadium campus camp theatre shop'.split(
    ' '
  );
export function record(i) {
  // Permute an integer using odd multipliers and xor shifts, then unpack distinct fields.
  let x = i >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  x = (x ^ (x >>> 16)) >>> 0;
  const name = names[x & 31],
    action = actions[(x >>> 5) & 31],
    place = colors[(x >>> 10) & 31] + ' ' + places[(x >>> 15) & 31],
    obj = objects[(x >>> 20) & 31],
    date = months[(x >>> 25) % 12] + ' ' + (1 + ((x >>> 25) % 28));
  const what = place + ' ' + obj,
    day = days[i % 7],
    when = times[i % 8];
  return [
    name + ' ' + action + ' the ' + what + ' on ' + date + '.',
    date + ' / ' + what + ' / ' + name + ' ' + action + ' it.',
    'Did ' + name + ' say who ' + action + ' the ' + what + '? ' + date,
    'Reminder for ' + date + ': ' + name + ' ' + action + ' the ' + what + '.',
    name + ' just ' + action + ' the ' + what + '. See you ' + day + ' ' + when + '.',
    'On ' + date + ', ' + name + ' ' + action + ' the ' + what + '.',
    'Re: ' + what + ' (' + date + '). ' + name + ' ' + action + ' it yesterday.',
    'FYI ' + name + ' ' + action + ' the ' + what + ' before ' + when + ' on ' + date + '.'
  ][i % 8];
}
