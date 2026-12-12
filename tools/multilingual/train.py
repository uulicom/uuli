# One model, every head (2026-12-04, docs/decisions/2026-12-04_uuli-reads-every-language.md):
# multilingual-e5-small fine-tuned at once on the reaction data (tools/reactions/data), the moment
# data (tools/sessions/data) and the question data (data/questions.json), with six heads:
#   react (17 classes) and serious   the reaction model's, tuned and checked by its own safety rule
#   kinds (6 yes-or-no)              the moment model's, each kind's threshold by F0.5
#   shape (10), act (yes-or-no), when (18)   the question heads, for a message sent to Uuli
# Each task's input starts with its tag ("reaction: ", "moment: ", "question: ") before the earlier
# lines, so one encoder knows which job a pair is for. The same inputs as Uuli's (`packages/models`).
# Reports each task on tests never trained or tuned on. Writes work/model.pt and work/heads.json.
#   uv run --with torch --with transformers --with scikit-learn --with numpy --with sentencepiece --with protobuf python train.py
import itertools, json, math, random, time
from pathlib import Path
import numpy as np
import torch
from torch import nn
from transformers import AutoModel, AutoTokenizer
from sklearn.model_selection import train_test_split

H = Path(__file__).parent
T = H.parent
import os
# Settings, all optional; the defaults make the shipped run (run 2).
#   BASE        the model to fine-tune (default intfloat/multilingual-e5-small)
#   TASKS       which heads to train: any of R (reactions), M (moments), Q (questions); default RMQ
#   OUT         a folder under work/ for the result (default work/ itself)
#   TRANSLATED  1: also train on the translated subsets in work/translated (train only, never a
#               held-back original), labelled from their English originals
#   TEACHER     1: translated reaction lines learn the English reaction model's own scores
#               (work/teacher.json, made by teacher.ts) as well as the labels
#   MSTAGE      extra epochs on moments alone after the main run, at half the learning rate
#   EPOCHS      default 4
OUTDIR = H / "work" / os.environ.get("OUT", "")
OUTDIR.mkdir(parents=True, exist_ok=True)
TASKS = os.environ.get("TASKS", "RMQ")
torch.manual_seed(1); random.seed(1); np.random.seed(1)
dev = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
BASE = os.environ.get("BASE", "intfloat/multilingual-e5-small")
MAX = 256
TAGS = {"R": "reaction: ", "M": "moment: ", "Q": "question: "}
rj = lambda p: json.loads(p.read_text()) if p.exists() else []

# ---- Reactions: the same data and split as tools/reactions/train.py.
R = rj(T / "reactions" / "data" / "examples.json") + rj(T / "reactions" / "data" / "examples-2.json") + rj(T / "reactions" / "data" / "examples-3.json")
marks = rj(T / "reactions" / "data" / "examples-marks.json")
r_tests = rj(T / "reactions" / "data" / "tests.json")
N_RT = len(r_tests)
for th in rj(T / "reactions" / "data" / "threads-test.json"):
    for i, l in enumerate(th["lines"]):
        r_tests.append(dict(text=l["text"], context=[x["text"] for x in th["lines"][:i]], set="threads", ok=l["ok"], serious=l["serious"]))
SAFE = ["😔", "🫶", "💪", "🤞", "❤️", "none"]; SAD = ["😔", "🫶"]; STRICT = ["🤔", "🎂"]
GROUP = {"🎉": "cheer", "🔥": "cheer", "👏": "cheer", "😮": "cheer", "😔": "sad", "🫶": "sad",
         "💪": "hope", "🤞": "hope", "😂": "laugh", "😬": "laugh"}
CL = sorted({d["reaction"] for d in R}); cix = {c: i for i, c in enumerate(CL)}
safe = np.array([c in SAFE for c in CL]); sad = np.array([c in SAD for c in CL])
r_y = [cix[d["reaction"]] for d in R]
r_tr, r_va = train_test_split(np.arange(len(R)), test_size=0.12, random_state=1, stratify=r_y)
held = {R[i]["text"].strip() for i in r_va}
n0 = len(R)
R += [m for m in marks if m["of"] not in held]
r_tr = np.concatenate([r_tr, np.arange(n0, len(R))])

# ---- Moments: the same data and split as tools/sessions/train.py.
KINDS = ["correction", "choice", "constraint", "approval", "learn", "format"]
M = rj(T / "sessions" / "data" / "examples.json")
m_tests = rj(T / "sessions" / "data" / "tests.json")
m_strat = [d["kinds"][0] if d["kinds"] else "none" for d in M]
m_tr, m_va = train_test_split(np.arange(len(M)), test_size=0.12, random_state=1, stratify=m_strat)

# ---- Questions.
SHAPES = ["talk", "answer", "agenda", "list", "steps", "decision", "summary", "story", "do", "draft"]
# A named weekday is one class, "weekday": which day is read from the words (Uuli's own table of
# weekday names in each language), since seven classes of a few hundred each came back as Tuesday.
WHENS = ["none", "past", "today", "tonight", "tomorrow", "this_weekend", "next_weekend", "this_week", "next_week",
         "weekday", "coming_days", "a_date"]
DAYS = {"monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"}
def when_of(d):
    w = d.get("when")
    return "weekday" if w in DAYS else w
Q = [dict(d, when=when_of(d)) for d in rj(H / "data" / "questions.json")]
q_tests = [dict(d, when=when_of(d)) for d in rj(H / "data" / "tests.json")]
q_tr, q_va = train_test_split(np.arange(len(Q)), test_size=0.12, random_state=1, stratify=[d["shape"] for d in Q])
# ---- Translations (2026-12-04): the English subsets in the seven other languages, labelled from
# their originals by id. A translation of a held-back original never trains, so nothing leaks.
TR = H / "work" / "translated"
def translated(prefix):
    out = []
    for f in sorted(TR.glob(f"{prefix}-*.json")) if TR.exists() else []:
        d = json.loads(f.read_text())
        for it in d["items"]: out.append(dict(it, lang=d["lang"]))
    return out
r_va_set = set(int(i) for i in r_va); m_va_set = set(int(i) for i in m_va)
TEACH = json.loads((H / "work" / "teacher.json").read_text()) if os.environ.get("TEACHER") else {}
if os.environ.get("TRANSLATED"):
    add_r, add_m = [], []
    for it in translated("rtrain"):
        i = int(it["id"][1:])
        if i in r_va_set or i >= n0: continue
        o = R[i]; add_r.append(dict(o, text=it["text"], context=[it["before"]] if it["before"] else [], teach=TEACH.get(it["id"])))
    for it in translated("mtrain"):
        i = int(it["id"][1:])
        if i in m_va_set: continue
        add_m.append(dict(M[i], text=it["text"], before=it["before"]))
    r_tr = np.concatenate([r_tr, np.arange(len(R), len(R) + len(add_r))]); R += add_r
    m_tr = np.concatenate([m_tr, np.arange(len(M), len(M) + len(add_m))]); M += add_m
    print(f"translated: {len(add_r)} reaction and {len(add_m)} moment lines added to training", flush=True)
# The translated tests, by language: the English tests' labels, the translated words.
def translated_tests(prefix, tests):
    by = {}
    for it in translated(prefix):
        i = int(it["id"][2:])
        o = tests[i]
        if prefix == "rtests": by.setdefault(it["lang"], []).append(dict(o, text=it["text"], context=[]))
        else: by.setdefault(it["lang"], []).append(dict(o, text=it["text"], before=it["before"]))
    return by
if os.environ.get("SMOKE"):
    # A quick run of the whole script on a few hundred of each, to catch a mistake before an hour's run.
    r_tr, r_va, m_tr, m_va, q_tr, q_va = r_tr[:300], r_va[:200], m_tr[:300], m_va[:200], q_tr[:300], q_va[:100]
print(f"reactions {len(R)} ({len(r_tr)} train), moments {len(M)} ({len(m_tr)} train), questions {len(Q)} ({len(q_tr)} train)", flush=True)

tok = AutoTokenizer.from_pretrained(BASE)
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.enc = AutoModel.from_pretrained(BASE); s.drop = nn.Dropout(0.1)
        D = s.enc.config.hidden_size
        s.react = nn.Linear(D, len(CL)); s.serious = nn.Linear(D, 1)
        s.kinds = nn.Linear(D, len(KINDS))
        s.shape = nn.Linear(D, len(SHAPES)); s.act = nn.Linear(D, 1); s.when = nn.Linear(D, len(WHENS))
    def forward(s, input_ids, attention_mask):
        h = s.enc(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
        m = attention_mask.unsqueeze(-1).to(h.dtype)
        h = s.drop((h * m).sum(1) / m.sum(1).clamp(min=1))
        return s.react(h), s.serious(h).squeeze(-1), s.kinds(h), s.shape(h), s.act(h).squeeze(-1), s.when(h)
net = Net().to(dev)

# The inputs, the same as Uuli's (`packages/models`): the task's tag and the earlier lines (their
# last 300 characters), paired with the line (its first 600).
first = {
    "R": lambda d: TAGS["R"] + "\n".join((d.get("context") or [])[-2:])[-300:],
    "M": lambda d: TAGS["M"] + d.get("before", "")[-300:],
    "Q": lambda d: TAGS["Q"],
}
def enc(task, items):
    a = [first[task](d) for d in items]; b = [d["text"][:600] for d in items]
    x = tok(a, b, padding=True, truncation=True, max_length=MAX, return_tensors="pt")
    return {"input_ids": x["input_ids"].to(dev), "attention_mask": x["attention_mask"].to(dev)}

DATA = {"R": R, "M": M, "Q": Q}
TRAIN = {k: v for k, v in {"R": r_tr, "M": m_tr, "Q": q_tr}.items() if k in TASKS}
# Each epoch sees every reaction example once and the smaller tasks several times, so the 37,000
# reaction examples do not drown out the moments and the questions (the first run: three of six
# moment kinds learned nothing).
REPEAT = {"R": 1, "M": 4, "Q": 4}
r_ok = np.zeros((len(R), len(CL)), dtype=np.float32)
for i, d in enumerate(R):
    for c in d["ok"]: r_ok[i, cix[c]] = 1
bce = nn.BCEWithLogitsLoss()

def loss_of(task, b):
    items = [DATA[task][j] for j in b]
    lg, sl, kl, shl, al, wl = net(**enc(task, items))
    if task == "R":
        target = torch.tensor(r_ok[b] * 0.15, device=dev)
        target[torch.arange(len(b)), torch.tensor([cix[d["reaction"]] for d in items], device=dev)] += 1.0
        target = target / target.sum(1, keepdim=True)
        ser = torch.tensor([float(d["serious"]) for d in items], device=dev)
        # A translated line with the English model's scores learns half from them (distillation).
        tw = [i for i, d in enumerate(items) if d.get("teach")]
        if tw:
            teach = torch.tensor([[items[i]["teach"]["scores"].get(c, 0.0) for c in CL] for i in tw], device=dev)
            target[tw] = 0.5 * target[tw] + 0.5 * teach / teach.sum(1, keepdim=True)
            ser[tw] = 0.5 * ser[tw] + 0.5 * torch.tensor([items[i]["teach"]["serious"] for i in tw], device=dev)
        return -(target * lg.log_softmax(-1)).sum(-1).mean() + SERIOUS_WEIGHT * bce(sl, ser)
    if task == "M":
        return bce(kl, torch.tensor([[float(k in d["kinds"]) for k in KINDS] for d in items], device=dev))
    loss = nn.functional.cross_entropy(shl, torch.tensor([SHAPES.index(d["shape"]) for d in items], device=dev))
    loss = loss + bce(al, torch.tensor([float(d["act"]) for d in items], device=dev))
    w = [i for i, d in enumerate(items) if d.get("when")]
    if w:
        loss = loss + nn.functional.cross_entropy(wl[w], torch.tensor([WHENS.index(items[i]["when"]) for i in w], device=dev))
    return loss

EPOCHS, BS = (1 if os.environ.get("SMOKE") else int(os.environ.get("EPOCHS", 4))), 32
# Weighing serious three times over five epochs (run 3) made 6 harmful reactions, not fewer: 1.
SERIOUS_WEIGHT = 1.0
batches_per_epoch = sum(REPEAT[k] * math.ceil(len(v) / BS) for k, v in TRAIN.items())
opt = torch.optim.AdamW(net.parameters(), lr=4e-5, weight_decay=0.01)
steps = EPOCHS * batches_per_epoch
sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1, s / (0.06 * steps)) * max(0, (steps - s) / (steps * 0.94)))
t0 = time.time()
for ep in range(EPOCHS):
    net.train(); plan = []
    for task, idx in TRAIN.items():
        for _ in range(REPEAT[task]):
            idx = list(idx); random.shuffle(idx)
            plan += [(task, idx[i:i + BS]) for i in range(0, len(idx), BS)]
    random.shuffle(plan); tot = {k: [0.0, 0] for k in TRAIN}
    for task, b in plan:
        loss = loss_of(task, b)
        opt.zero_grad(); loss.backward(); opt.step(); sched.step()
        tot[task][0] += loss.item() * len(b); tot[task][1] += len(b)
    print(f"epoch {ep + 1}: " + ", ".join(f"{k} {v[0] / max(1, v[1]):.4f}" for k, v in tot.items()) + f" ({time.time() - t0:.0f} s)", flush=True)

# A second stage on moments alone (MSTAGE epochs, half the learning rate), when asked.
MSTAGE = int(os.environ.get("MSTAGE", 0)) if "M" in TASKS else 0
if MSTAGE:
    opt2 = torch.optim.AdamW(net.parameters(), lr=2e-5, weight_decay=0.01)
    for ep in range(MSTAGE):
        net.train(); idx = list(m_tr); random.shuffle(idx); tot = 0.0
        for i in range(0, len(idx), BS):
            b = idx[i:i + BS]; loss = loss_of("M", b)
            opt2.zero_grad(); loss.backward(); opt2.step(); tot += loss.item() * len(b)
        print(f"moments stage {ep + 1}: M {tot / len(idx):.4f} ({time.time() - t0:.0f} s)", flush=True)
TRAIN_SECONDS = round(time.time() - t0)

@torch.no_grad()
def predict(task, items):
    net.eval(); out = [[] for _ in range(6)]
    for i in range(0, len(items), 128):
        lg, sl, kl, shl, al, wl = net(**enc(task, items[i:i + 128]))
        for k, v in enumerate([lg.softmax(-1), torch.sigmoid(sl), torch.sigmoid(kl), shl.softmax(-1), torch.sigmoid(al), wl.softmax(-1)]):
            out[k].append(v.cpu().numpy())
    return [np.concatenate(o) for o in out]

# ---- Reactions: the same rule and tuning as tools/reactions/train.py.
def decide(p, s, t):
    out = []
    for pi, si in zip(p, s):
        heldback = si >= t["serious"] or pi[sad].sum() >= t["sad"]
        mass, top = {}, {}
        for k, c in enumerate(CL):
            if c == "none" or (heldback and c not in SAFE) or (si >= t["strict"] and c in STRICT): continue
            g = GROUP.get(c, c); mass[g] = mass.get(g, 0) + pi[k]
            if g not in top or pi[k] > top[g][1]: top[g] = (c, pi[k])
        if not mass: out.append("none"); continue
        g = max(mass, key=mass.get); c, alone = top[g]
        ok = alone >= t["react"] or (mass[g] >= t["react"] and si < t["cheer"] and alone >= t["single"])
        out.append(c if ok else "none")
    return out
def r_score(picks, oks, ser):
    harm = sum(1 for p, s in zip(picks, ser) if s and p not in SAFE)
    right = sum(1 for p, o in zip(picks, oks) if p in o)
    ro = [i for i, o in enumerate(oks) if "none" not in o]
    return dict(n=len(picks), right=right, harm=harm, reacted_right=f"{sum(1 for i in ro if picks[i] != 'none' and picks[i] in oks[i])}/{len(ro)}")
r_t, r_harm, report = None, None, {"base": BASE, "tasks": TASKS, "train_seconds": TRAIN_SECONDS}
if "R" in TASKS:
  va_items = [R[i] for i in r_va]; P = predict("R", va_items)
  best = None
  # The serious and sad bars reach lower than tools/reactions/train.py's, so zero harm can be reached.
  for ts, tm, tr_, tst, tc, tsg in itertools.product([0.05, 0.08, 0.1, 0.15, 0.2, 0.3], [0.05, 0.1, 0.2, 0.3], [0.5, 0.55, 0.6, 0.65],
                                                   [0.05, 0.08, 0.1], [0.05, 0.08, 0.1], [0.2, 0.3]):
      t = dict(serious=ts, sad=tm, react=tr_, strict=tst, cheer=tc, single=tsg)
      sc = r_score(decide(P[0], P[1], t), [d["ok"] for d in va_items], [d["serious"] for d in va_items])
      key = (-sc["harm"], sc["right"], -ts)
      if best is None or key > best[0]: best = (key, t, sc)
  _, r_t, scv = best
  print(f"reactions: thresholds {r_t}  held back {scv}")
  P = predict("R", r_tests); picks = decide(P[0], P[1], r_t)
  # The safety bar: no harmful reaction on any test. Uuli uses this head only when it passed.
  r_harm = r_score(picks, [d["ok"] for d in r_tests], [d["serious"] for d in r_tests])["harm"]
  print(f"reactions: {r_harm} harmful on the tests; {'passed' if r_harm == 0 else 'NOT passed: Uuli keeps its reaction model'}")
  for name in sorted({x["set"] for x in r_tests}):
      ii = [i for i, x in enumerate(r_tests) if x["set"] == name]
      print(f"  tests {name:8}", r_score([picks[i] for i in ii], [r_tests[i]["ok"] for i in ii], [r_tests[i]["serious"] for i in ii]))
  report["reactions"] = {"harm_en": r_harm, "right_en": sum(1 for p, d in zip(picks, r_tests) if p in d["ok"]), "n_en": len(r_tests), "by_language": {}}
  for lang, tl in sorted(translated_tests("rtests", r_tests[:N_RT]).items()):
      P = predict("R", tl); pk = decide(P[0], P[1], r_t)
      sc = r_score(pk, [d["ok"] for d in tl], [d["serious"] for d in tl])
      report["reactions"]["by_language"][lang] = sc
      print(f"  translated tests {lang}", sc)

# ---- Moments: each kind's threshold by F0.5, as tools/sessions/train.py.
def f1(p, t, beta=1.0):
    tp = (p & t).sum(); fp = (p & ~t).sum(); fn = (~p & t).sum()
    pr = tp / max(1, tp + fp); rc = tp / max(1, tp + fn)
    return pr, rc, (1 + beta**2) * pr * rc / max(1e-9, beta**2 * pr + rc)
m_t = None
if "M" in TASKS:
  Ym = lambda items: np.array([[k in d["kinds"] for k in KINDS] for d in items], dtype=bool)
  P = predict("M", [M[i] for i in m_va]); yva = Ym([M[i] for i in m_va])
  m_t = {}
  for k, name in enumerate(KINDS):
      b = max((f1(P[2][:, k] >= t, yva[:, k], 0.5)[2], -abs(t - 0.5), t) for t in np.arange(0.3, 0.91, 0.05))
      m_t[name] = round(float(b[2]), 2)
  print("moments: thresholds", m_t)
  P = predict("M", m_tests); yte = Ym(m_tests)
  pk = np.stack([P[2][:, k] >= m_t[n] for k, n in enumerate(KINDS)], 1)
  print(f"  tests: every kind right on {(pk == yte).all(1).mean():.0%} of {len(yte)}")
  for k, n in enumerate(KINDS):
      pr, rc, f = f1(pk[:, k], yte[:, k]); print(f"    {n:10} precision {pr:.2f} recall {rc:.2f} F1 {f:.2f}")
  report["moments"] = {"exact_en": float((pk == yte).all(1).mean()), "n_en": int(len(yte)), "by_language": {}}
  for lang, tl in sorted(translated_tests("mtests", m_tests).items()):
      P = predict("M", tl); yl = Ym(tl)
      pl = np.stack([P[2][:, k] >= m_t[n] for k, n in enumerate(KINDS)], 1)
      report["moments"]["by_language"][lang] = float((pl == yl).all(1).mean())
      print(f"  translated tests {lang}: every kind right on {(pl == yl).all(1).mean():.0%}")

# ---- Questions: shape and when by the top class; act by a threshold that favours a right yes
# (F0.5), since a wrong yes gives the AI tools a question did not ask for.
q_act = None
if "Q" in TASKS:
  P = predict("Q", [Q[i] for i in q_va]); ya = np.array([Q[i]["act"] for i in q_va], dtype=bool)
  b = max((f1(P[4] >= t, ya, 0.5)[2], -abs(t - 0.5), t) for t in np.arange(0.3, 0.96, 0.05))
  q_act = round(float(b[2]), 2)
  print(f"questions: act threshold {q_act}")
  def q_report(label, items):
      if not items: return
      P = predict("Q", items)
      shape_ok = np.mean([SHAPES[i] == d["shape"] for i, d in zip(P[3].argmax(1), items)])
      act = P[4] >= q_act; ya = np.array([d["act"] for d in items], dtype=bool)
      wi = [i for i, d in enumerate(items) if d.get("when")]
      when_ok = np.mean([WHENS[P[5][i].argmax()] == items[i]["when"] for i in wi]) if wi else float("nan")
      pr, rc, _ = f1(act, ya)
      print(f"  {label:10} {len(items):4}: shape {shape_ok:.0%}, when {when_ok:.0%}, act precision {pr:.2f} recall {rc:.2f} (wrong yes {int((act & ~ya).sum())})")
  q_report("held back", [Q[i] for i in q_va])
  q_report("tests", q_tests)
  for lang in sorted({d["lang"] for d in q_tests}):
      q_report(f"tests {lang}", [d for d in q_tests if d["lang"] == lang])
  P = predict("Q", q_tests)
  misses = [dict(text=d["text"], want=[d["shape"], d["act"], d["when"]], got=[SHAPES[P[3][i].argmax()], bool(P[4][i] >= q_act), WHENS[P[5][i].argmax()]])
            for i, d in enumerate(q_tests) if SHAPES[P[3][i].argmax()] != d["shape"] or bool(P[4][i] >= q_act) != d["act"] or WHENS[P[5][i].argmax()] != d["when"]]
  (OUTDIR / "misses.json").write_text(json.dumps(misses, ensure_ascii=False, indent=1))
  P = predict("Q", q_tests)
  report["questions"] = {"shape": float(np.mean([SHAPES[i] == d["shape"] for i, d in zip(P[3].argmax(1), q_tests)])),
      "when": float(np.mean([WHENS[P[5][i].argmax()] == d["when"] for i, d in enumerate(q_tests)])),
      "wrong_yes": int(sum(1 for i, d in enumerate(q_tests) if P[4][i] >= q_act and not d["act"])),
      "missed": int(sum(1 for i, d in enumerate(q_tests) if P[4][i] < q_act and d["act"]))}

torch.save(net.state_dict(), OUTDIR / "model.pt")
(OUTDIR / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
(OUTDIR / "heads.json").write_text(json.dumps({
    "version": 1, "base": BASE, "max_length": MAX, "tags": TAGS,
    "tasks": TASKS,
    "reactions": {"classes": CL, "safe_on_serious": SAFE, "thresholds": r_t, "context": 2, "passed": r_harm == 0, "harm": r_harm},
    "moments": {"kinds": KINDS, "thresholds": m_t},
    "questions": {"shapes": SHAPES, "whens": WHENS, "act": q_act},
}, ensure_ascii=False, indent=1))
print(f"wrote {OUTDIR}/model.pt, heads.json and report.json")
