// A rule's answers: what `effectOf` says is who the rule keeps its topic from, for every rule and
// every reader; the rule stored is exactly the arguments the tool passed; and no rule of the
// user's own ever holds a line from their own chat. Every rule, name and line is invented.
// docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { READER_GROUPS, type Guardrail, type RuleArgs } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
import { forAll, genRuleAnswers, type Rng } from './property/gen.ts';

useThrowawayHome('rule-effect', { closeMemory: true });

const { useEmbedder } = await import('@uuli/models');
const { GROUPS, GROUP_LABEL, keptFrom } = await import('../src/lib/server/gate/audience.ts');
const { effectOf, makeRuleFrom, changeRuleTo, listRuleAnswers, ruleArgsOf, ruleLineForAi } =
  await import('../src/lib/server/gate/rule-answers.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));
beforeEach(async () => {
  await emptyMemory();
});

const PEOPLE = ['Hal Brennan', 'Owen Marsh', 'Dina Arden', 'Rafi Sato', 'June Ebbs'];
const THINGS = ['the rent arrears', 'the kiln repair', 'the Lowther job offer', 'my therapy'];

/** A stored rule from generated answers. */
function ruleFrom(r: Rng): Guardrail {
  const a = genRuleAnswers(r);
  // A name may know only when the rule does not also keep it from them by name.
  const mayKnow = a.people.mayKnow.filter((m) => !a.people.keptFrom.includes(m));
  return {
    id: `user:${r.int(0, 1e9)}`,
    kind: 'never_say',
    phrase: r.pick(THINGS),
    builtin: false,
    enabled: true,
    people: a.people.keptFrom,
    except: mayKnow,
    groups: a.people.groups,
    ...(a.standIn ? { standIn: a.standIn } : {})
  };
}

/** The people line's two halves: who it is kept from, and who may still know. */
function peopleSaid(line: string): { kept: string; may: string } {
  const [kept, may = ''] = line.split(', but ');
  return { kept, may };
}

test('what effectOf says is who the rule keeps its topic from, for every rule and every reader', async () => {
  await forAll(20261209, 3000, ruleFrom, (rule) => {
    const e = effectOf(rule);
    const { kept, may } = peopleSaid(e.people);
    // Nothing is kept from the user's AI or their own screens.
    if (keptFrom(rule, { to: 'tools' })) return 'kept from the connected AI';
    if (keptFrom(rule, { to: 'own' })) return 'kept from their own screen';
    // A draft for a person named in the rule, one who may know, and one it never names.
    for (const p of rule.people ?? []) {
      const r = { to: 'someone' as const, who: p, group: 'family' as const };
      const told = kept.includes(p) && !may.includes(p);
      if (keptFrom(rule, r) !== told) return `${p}: gate ${keptFrom(rule, r)}, line "${e.people}"`;
    }
    for (const p of rule.except ?? []) {
      const r = { to: 'someone' as const, who: p, group: 'work' as const };
      const none = kept.startsWith('Kept from: no one');
      if (keptFrom(rule, r) || (!none && !may.includes(p)))
        return `${p} may know, line "${e.people}"`;
    }
    const anyone = kept.includes(GROUP_LABEL['anyone I write to']);
    // A stranger who is surely in no group, and a member of each group.
    const stranger = {
      to: 'someone' as const,
      who: 'Zed Quill',
      group: 'none' as const
    };
    if (keptFrom(rule, stranger) !== anyone) return `stranger: line "${e.people}"`;
    for (const g of GROUPS) {
      const member = {
        to: 'someone' as const,
        who: 'Ines Kowal',
        group: g
      };
      const named = anyone || kept.includes(GROUP_LABEL[g]);
      if (keptFrom(rule, member) !== named) return `${g} member: line "${e.people}"`;
    }
    return true;
  });
});

/** Arguments a rule tool might pass, any mix of answers left out. */
function argsFrom(r: Rng): RuleArgs {
  return {
    what: r.pick(THINGS),
    ...(r.chance(0.7) ? { keptFrom: r.pickN(PEOPLE, r.int(0, 3)) } : {}),
    ...(r.chance(0.6) ? { groups: r.pickN(READER_GROUPS, r.int(0, 2)) } : {}),
    ...(r.chance(0.4) ? { mayKnow: r.pickN(PEOPLE, r.int(0, 1)) } : {}),
    ...(r.chance(0.3) ? { standIn: r.pick(['a family thing', 'a work matter']) } : {}),
    ...(r.chance(0.3) ? { maySay: r.pickN(['Friday', 'the shop', 'two weeks'], r.int(1, 2)) } : {})
  };
}

const sortedArgs = (a: RuleArgs) => ({
  ...a,
  keptFrom: [...(a.keptFrom ?? [])].sort(),
  groups: [...(a.groups ?? [])].sort(),
  mayKnow: [...(a.mayKnow ?? [])].sort()
});

test("the rule stored is exactly the tool's arguments, and a change keeps what it leaves out", async () => {
  await forAll(9120, 40, argsFrom, async (args) => {
    await emptyMemory();
    const made = await makeRuleFrom(args);
    const [stored] = await listRuleAnswers();
    const want = ruleArgsOf(args);
    assert.deepEqual(sortedArgs(stored.args), sortedArgs(want));
    assert.deepEqual(stored.effect, made.effect);
    assert.ok(ruleLineForAi(stored).includes(made.effect.people));
    // Each answer changed alone: the one given moves, every other stays as stored.
    const mayKnow = want.mayKnow.length ? [] : ['Zed Quill'];
    const changed = await changeRuleTo(made.id, { mayKnow });
    assert.ok(changed);
    const [after] = await listRuleAnswers();
    assert.deepEqual(sortedArgs(after.args), sortedArgs({ ...want, mayKnow }));
    assert.deepEqual(changed.before.except ?? [], want.mayKnow, 'Undo has the rule as it was');
    return true;
  });
});

test("no rule of the user's own ever holds a line from their own chat", async () => {
  await forAll(4410, 12, argsFrom, async (args) => {
    await emptyMemory();
    await makeRuleFrom(args);
    const line = { text: `Remember ${ruleArgsOf(args).what} is due on Friday` };
    const chat = await openGate('chat');
    if ((await chat.keep([line])).length !== 1) return 'a topic rule held a line';
    return true;
  });
});
