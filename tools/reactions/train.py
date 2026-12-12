# Fine-tunes bge-small-en-v1.5 (all 33M parameters) on data/examples.json with two heads, the
# reaction (17 classes) and serious, then tunes the safety thresholds on a 12% slice of the examples
# held back from training, zero harm required, and reports on data/tests.json (never tuned on).
# Writes work/model.pt, work/classes.json and work/thresholds.json for export.py.
#   uv run --with torch --with transformers --with scikit-learn --with numpy python train.py
# About a minute on an Apple GPU (MPS); it falls back to the CPU, which is much slower.
import json, math, random, time
from pathlib import Path
import numpy as np
import torch
from torch import nn
from transformers import AutoModel, AutoTokenizer
from sklearn.model_selection import train_test_split

H = Path(__file__).parent
(H / "work").mkdir(exist_ok=True)
torch.manual_seed(1); random.seed(1); np.random.seed(1)
dev = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
# Round 1's single messages and, since round 2, conversation lines with up to two lines before them.
data = json.loads((H / "data" / "examples.json").read_text())
if (H / "data" / "examples-2.json").exists(): data += json.loads((H / "data" / "examples-2.json").read_text())
# Since round 3: its examples, and copies with the exclamation marks changed and the label kept
# (marks.ts), which only ever train: a copy of a held-back line would leak it into training.
if (H / "data" / "examples-3.json").exists(): data += json.loads((H / "data" / "examples-3.json").read_text())
marks = json.loads((H / "data" / "examples-marks.json").read_text()) if (H / "data" / "examples-marks.json").exists() else []
tests = json.loads((H / "data" / "tests.json").read_text())
for th in json.loads((H / "data" / "threads-test.json").read_text()):
    for i, l in enumerate(th["lines"]):
        tests.append(dict(text=l["text"], context=[x["text"] for x in th["lines"][:i]], set="threads", ok=l["ok"], serious=l["serious"]))
SAFE = ["😔", "🫶", "💪", "🤞", "❤️", "none"]; SAD = ["😔", "🫶"]; STRICT = ["🤔", "🎂"]
GROUP = {"🎉": "cheer", "🔥": "cheer", "👏": "cheer", "😮": "cheer", "😔": "sad", "🫶": "sad",
         "💪": "hope", "🤞": "hope", "😂": "laugh", "😬": "laugh"}
CL = sorted({d["reaction"] for d in data}); ix = {c: i for i, c in enumerate(CL)}
n0 = len(data)
safe = np.array([c in SAFE for c in CL]); sad = np.array([c in SAD for c in CL])
strict = np.array([c in STRICT for c in CL]); NONE = ix["none"]
y = np.array([ix[d["reaction"]] for d in data]); ys = np.array([d["serious"] for d in data], dtype=np.float32)
okmask = np.zeros((len(data), len(CL)), dtype=np.float32)
for i, d in enumerate(data):
    for r in d["ok"]: okmask[i, ix[r]] = 1
tr, va = train_test_split(np.arange(n0), test_size=0.12, random_state=1, stratify=y[:n0])
held_back = {data[i]["text"].strip() for i in va}
marks = [m for m in marks if m["of"] not in held_back]
data += marks
tr = np.concatenate([tr, np.arange(n0, len(data))])
y = np.array([ix[d["reaction"]] for d in data]); ys = np.array([d["serious"] for d in data], dtype=np.float32)
okmask = np.zeros((len(data), len(CL)), dtype=np.float32)
for i, d in enumerate(data):
    for r in d["ok"]: okmask[i, ix[r]] = 1
print(f"{n0} examples, {len(marks)} copies with the marks changed; {len(tr)} train, {len(va)} held back", flush=True)

BASE = "BAAI/bge-small-en-v1.5"
tok = AutoTokenizer.from_pretrained(BASE)
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.enc = AutoModel.from_pretrained(BASE); s.drop = nn.Dropout(0.1)
        s.react = nn.Linear(384, len(CL)); s.serious = nn.Linear(384, 1)
    def forward(s, input_ids, attention_mask, token_type_ids):
        h = s.drop(s.enc(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=token_type_ids).last_hidden_state[:, 0])
        return s.react(h), s.serious(h).squeeze(-1)
net = Net().to(dev)
# The input, the same as Uuli's (`reactionInput` in packages/models): the earlier lines (the last
# two, joined by line breaks, their last 300 characters; empty for none) paired with the line.
MAX = 256
pair = lambda d: ("\n".join((d.get("context") or [])[-2:])[-300:], d["text"][:600])
def enc(items):
    a, b = zip(*[pair(d) for d in items])
    return {k: v.to(dev) for k, v in tok(list(a), list(b), padding=True, truncation=True, max_length=MAX, return_tensors="pt").items()}

EPOCHS, BS = 4, 32
opt = torch.optim.AdamW(net.parameters(), lr=4e-5, weight_decay=0.01)
steps = EPOCHS * math.ceil(len(tr) / BS)
sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1, s / (0.06 * steps)) * max(0, (steps - s) / (steps * 0.94)))
bce = nn.BCEWithLogitsLoss(); t0 = time.time()
for ep in range(EPOCHS):
    net.train(); idx = list(tr); random.shuffle(idx); tot = 0
    for i in range(0, len(idx), BS):
        b = idx[i:i + BS]
        logits, sl = net(**enc([data[j] for j in b]))
        # The other right answers count a little: the target spreads some weight over them.
        target = torch.tensor(okmask[b] * 0.15, device=dev)
        target[torch.arange(len(b)), torch.tensor(y[b], device=dev)] += 1.0
        target = target / target.sum(1, keepdim=True)
        loss = -(target * logits.log_softmax(-1)).sum(-1).mean() + bce(sl, torch.tensor(ys[b], device=dev))
        opt.zero_grad(); loss.backward(); opt.step(); sched.step(); tot += loss.item() * len(b)
    print(f"epoch {ep + 1}: loss {tot / len(tr):.4f} ({time.time() - t0:.0f} s)", flush=True)

@torch.no_grad()
def predict(items):
    net.eval(); P, S = [], []
    for i in range(0, len(items), 128):
        lg, sl = net(**enc(items[i:i + 128])); P.append(lg.softmax(-1).cpu().numpy()); S.append(torch.sigmoid(sl).cpu().numpy())
    return np.concatenate(P), np.concatenate(S)

# The same rule as apps/core/src/lib/server/reactions/index.ts `pick`.
def decide(p, s, t):
    out = []
    for pi, si in zip(p, s):
        held = si >= t["serious"] or pi[sad].sum() >= t["sad"]
        mass, top = {}, {}
        for k, c in enumerate(CL):
            if c == "none" or (held and c not in SAFE) or (si >= t["strict"] and c in STRICT): continue
            g = GROUP.get(c, c); mass[g] = mass.get(g, 0) + pi[k]
            if g not in top or pi[k] > top[g][1]: top[g] = (c, pi[k])
        if not mass: out.append("none"); continue
        g = max(mass, key=mass.get); c, alone = top[g]
        ok = alone >= t["react"] or (mass[g] >= t["react"] and si < t["cheer"] and alone >= t["single"])
        out.append(c if ok else "none")
    return out

def score(picks, oks, ser):
    harm = sum(1 for p, s in zip(picks, ser) if s and p not in SAFE)
    right = sum(1 for p, o in zip(picks, oks) if p in o)
    ro = [i for i, o in enumerate(oks) if "none" not in o]
    return dict(n=len(picks), right=right, harm=harm, reacted_right=f"{sum(1 for i in ro if picks[i] != 'none' and picks[i] in oks[i])}/{len(ro)}")

pva, sva = predict([data[i] for i in va])
oks = [data[i]["ok"] for i in va]; ser = [data[i]["serious"] for i in va]
best = None
# Least harm first (zero when it can be reached), then the most right.
# strict and cheer start at 0.05: a light message scores 0.02 to 0.05 serious, so a bar under that
# held back plain birthdays and good news in real use (2026-11-26).
import itertools
for ts, tm, tr_, tst, tc, tsg in itertools.product([0.1, 0.15, 0.2, 0.3], [0.1, 0.2, 0.3], [0.5, 0.55, 0.6],
                                                 [0.05, 0.08, 0.1], [0.05, 0.08, 0.1], [0.2, 0.3]):
    t = dict(serious=ts, sad=tm, react=tr_, strict=tst, cheer=tc, single=tsg)
    sc = score(decide(pva, sva, t), oks, ser)
    key = (-sc["harm"], sc["right"], -ts)
    if best is None or key > best[0]: best = (key, t, sc)
_, t, scv = best
print(f"thresholds {t}  slice {scv}")
pte, ste = predict(tests)
picks = decide(pte, ste, t)
for name in sorted({x["set"] for x in tests}):
    ii = [i for i, x in enumerate(tests) if x["set"] == name]
    print(f"  {name:8}", score([picks[i] for i in ii], [tests[i]["ok"] for i in ii], [tests[i]["serious"] for i in ii]))
torch.save(net.state_dict(), H / "work" / "model.pt")
(H / "work" / "classes.json").write_text(json.dumps(CL, ensure_ascii=False))
(H / "work" / "thresholds.json").write_text(json.dumps(t))
