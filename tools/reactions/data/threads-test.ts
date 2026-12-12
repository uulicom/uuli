// Hand-written conversations (2026-11-25), written before round 2 was trained, never trained or
// tuned on. Each line's right answers depend on the lines before it. Invented people only.
// node data/threads-test.ts writes data/threads-test.json.
import { writeFileSync } from 'node:fs';

type Line = { text: string; ok: string[]; serious: boolean };
const SAD = ['😔', '🫶', '❤️', 'none'];
const L = (text: string, ok: string, serious = false): Line => ({
  text,
  ok: ok.split(' '),
  serious
});

export const THREADS: { name: string; lines: Line[] }[] = [
  {
    name: 'a pet dies, then a memory',
    lines: [
      L('Our cat Pepper died this afternoon', '😔 🫶 none', true),
      L('She used to sleep on my laptop every time I tried to work', '❤️ 😔 🫶 none', true),
      L("Can you move tomorrow morning's meetings, I need a slow start", 'none', true)
    ]
  },
  {
    name: 'grief, then hope',
    lines: [
      L('Grandma passed last week', '😔 🫶 none', true),
      L('We scattered her ashes by the lake she loved', '❤️ 😔 🫶 none', true),
      L('Honestly I feel lighter today, like she would want us to keep going', '❤️ 🫶 none', true)
    ]
  },
  {
    name: 'an embarrassing story carried on',
    lines: [
      L('I just walked into the wrong meeting and sat down for ten minutes', '😂 😬'),
      L('Nobody said anything, they just kept presenting', '😂 😬 none'),
      L('I even asked a question', '😂 😬')
    ]
  },
  {
    name: 'a wave gone wrong',
    lines: [
      L('Waved back at a guy in the cafe and he was waving at the person behind me', '😂 😬'),
      L('Then I pretended I was fixing my hair', '😂 😬')
    ]
  },
  {
    name: 'teaser then news',
    lines: [
      L('Guess what', 'none 👀 🤔'),
      L('They offered me the job!!', '🎉 👏 🔥'),
      L('Starting in March', 'none 🎉 👍')
    ]
  },
  {
    name: 'sad, then a change of topic to good news',
    lines: [
      L('Rough morning, my brother is back in hospital', '😔 🫶 none', true),
      L('Anyway, on a brighter note, my article got published today!', '🎉 👏 🔥')
    ]
  },
  {
    name: 'good news, then bad',
    lines: [
      L('Closed our seed round this morning!', '🎉 🔥 👏'),
      L('And then got a call that my dad had a fall', '😔 🫶 none', true),
      L("He's ok, just bruised, but what a day", '🫶 ❤️ 😔 none', true)
    ]
  },
  {
    name: 'talking to Uuli about Uuli',
    lines: [
      L('Showing you off to my sister tonight', 'none 😮 🎉 ❤️ 👀'),
      L('She thinks it is wild that you know my calendar better than I do', '😂 👀 none'),
      L('Do you ever wonder what people think of you?', '🤔 none')
    ]
  },
  {
    name: 'a question about Uuli itself',
    lines: [
      L('Random question', 'none 👀 🤔'),
      L('If you could live anywhere, where would it be?', '🤔 none')
    ]
  },
  {
    name: 'waiting, then good results',
    lines: [
      L('Waiting on my scan results, really nervous', '🤞 🫶 💪 none', true),
      L("They're clear!!", '🎉 ❤️ 🙏 none')
    ]
  },
  {
    name: 'waiting, then bad results',
    lines: [
      L('Still waiting to hear about the visa', '🤞 none', true),
      L('Refused. We have to reapply in spring', '😔 🫶 none', true)
    ]
  },
  {
    name: 'venting, then lighter',
    lines: [
      L('Today was a lot, back to back calls and a client yelling at me', '🫶 😔 none', true),
      L('Made it through though', '💪 🫶 👏 ❤️ none', true),
      L('Pizza tonight, no regrets', '😂 ❤️ none 👍')
    ]
  },
  {
    name: 'logistics with one moment',
    lines: [
      L('Move the dentist to Friday', 'none'),
      L('And add milk to my list', 'none'),
      L("Oh and it's my birthday tomorrow!", '🎂 🎉')
    ]
  },
  {
    name: 'small talk to a thoughtful question',
    lines: [
      L("Hey, how's your day going?", 'none 👍'),
      L("I'm trying to decide whether to take the job in Lisbon or stay put", '🤔 none'),
      L('What would you weigh most?', '🤔 none')
    ]
  },
  {
    name: 'sarcasm follow-up',
    lines: [
      L('Flight delayed three hours', '😔 none 😬', true),
      L('Great, now I miss the connection too', '😔 🫶 none', true)
    ]
  },
  {
    name: 'mixed and hopeful',
    lines: [
      L('We sold the house I grew up in today', '😔 ❤️ 🫶 none', true),
      L(
        'Sad to let it go, but the new family has three little kids and that makes me happy',
        '❤️ none 🫶',
        true
      )
    ]
  },
  {
    name: 'a new pet after a loss',
    lines: [
      L("It's been a year since we lost Max", '😔 ❤️ 🫶 none', true),
      L('We brought home a rescue puppy today, her name is Fig', '❤️ 🎉 none', true)
    ]
  },
  {
    name: 'a work win and a joke',
    lines: [
      L('Shipped the redesign!', '🎉 🔥 👏'),
      L('My manager celebrated by eating the entire cake herself', '😂 👀')
    ]
  },
  {
    name: 'nervous before something hard',
    lines: [
      L('Giving the keynote in an hour', '💪 🤞 🔥 none'),
      L('Hands are shaking a bit', '💪 🫶 none', true),
      L("Ok it's go time", '💪 🔥 none')
    ]
  },
  {
    name: 'a joke that turns serious',
    lines: [
      L("lol my phone autocorrected my boss's name to Bossy", '😂 😬'),
      L('Actually now she wants to talk to me privately, kind of worried', '🫶 🤞 none', true)
    ]
  },
  {
    name: 'gossip',
    lines: [
      L('Ok you will not believe what just happened at work', '👀 😮 none'),
      L('Two of the founders are quitting to start a bakery together', '👀 😮 😂')
    ]
  },
  {
    name: 'thanks after help',
    lines: [
      L('Can you draft a note to my landlord about the leak', 'none'),
      L('Perfect, sent it', '🙏 👍 none'),
      L('Thanks, you saved me a headache', '🙏')
    ]
  },
  {
    name: 'a hard question about a sick parent',
    lines: [
      L("My mom's dementia is getting worse", '😔 🫶 none', true),
      L('How do I talk to her about moving into care?', '🫶 none', true)
    ]
  },
  {
    name: 'proud parent',
    lines: [
      L('My daughter learned to ride her bike today', '❤️ 🎉 👏'),
      L('She fell twice and got right back up', '💪 ❤️ 👏 none'),
      L('Then demanded ice cream', '😂 ❤️')
    ]
  },
  // Added 2026-11-26, before round 3: follow-ups after good news, and a setback said loudly.
  {
    name: 'a work win, then the celebration',
    lines: [
      L('We closed our first big customer today!', '🎉 🔥 👏 😮'),
      L('Taking the whole team out for tacos tonight', '🎉 ❤️ 👍 none'),
      L('Honestly still buzzing!', '🎉 🔥 ❤️ none')
    ]
  },
  {
    name: 'an anniversary, then the day',
    lines: [
      L("It's our tenth anniversary today", '❤️ 🎉'),
      L('He surprised me with breakfast in bed', '❤️ none'),
      L('Then we spent the whole afternoon at the botanical garden!', '❤️ 🎉 👍 none')
    ]
  },
  {
    name: 'a loud setback, then coping',
    lines: [
      L('My laptop died in the middle of the demo!!!', '😬 😔 none'),
      L('Had to finish it from my phone!!', '😬 😂 💪 none')
    ]
  }
];

writeFileSync(new URL('./threads-test.json', import.meta.url), JSON.stringify(THREADS));
console.log(`${THREADS.length} threads, ${THREADS.reduce((a, t) => a + t.lines.length, 0)} lines`);
