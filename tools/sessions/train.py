# Fine-tunes bge-small-en-v1.5 (all 33M parameters) on data/examples.json to read the moment kinds
# in a line typed to an AI: one yes-or-no output per kind, since a line can be several ("yes, but
# shorter" is an approval and format feedback). The threshold for each kind is tuned on a 12% slice
# held back from training, for the best F0.5 (being right counts more than finding all); then it
# reports on data/tests.json, written by hand and never trained or tuned on. Writes work/model.pt and work/moments.json for export.py.
#   uv run --with torch --with transformers --with scikit-learn --with numpy python train.py
# A few minutes on an Apple GPU (MPS); it falls back to the CPU, which is much slower.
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
KINDS = ["correction", "choice", "constraint", "approval", "learn", "format"]
data = json.loads((H / "data" / "examples.json").read_text())
tests = json.loads((H / "data" / "tests.json").read_text())
Y = lambda items: np.array([[k in d["kinds"] for k in KINDS] for d in items], dtype=np.float32)
y = Y(data)
# Stratify on the first kind (or none), so every kind is in the held-back slice.
strat = [d["kinds"][0] if d["kinds"] else "none" for d in data]
tr, va = train_test_split(np.arange(len(data)), test_size=0.12, random_state=1, stratify=strat)
print(f"{len(data)} examples; {len(tr)} train, {len(va)} held back", flush=True)

BASE = "BAAI/bge-small-en-v1.5"
tok = AutoTokenizer.from_pretrained(BASE)
class Net(nn.Module):
    def __init__(s):
        super().__init__(); s.enc = AutoModel.from_pretrained(BASE); s.drop = nn.Dropout(0.1)
        s.kinds = nn.Linear(384, len(KINDS))
    def forward(s, input_ids, attention_mask, token_type_ids):
        h = s.drop(s.enc(input_ids=input_ids, attention_mask=attention_mask, token_type_ids=token_type_ids).last_hidden_state[:, 0])
        return s.kinds(h)
net = Net().to(dev)
# The input, the same as Uuli's (`momentInput` in packages/models): the end of the AI's words before
# the line (its last 300 characters; empty when not known) paired with the line (its first 600).
MAX = 256
pair = lambda d: (d["before"][-300:], d["text"][:600])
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
        loss = bce(net(**enc([data[j] for j in b])), torch.tensor(y[b], device=dev))
        opt.zero_grad(); loss.backward(); opt.step(); sched.step(); tot += loss.item() * len(b)
    print(f"epoch {ep + 1}: loss {tot / len(tr):.4f} ({time.time() - t0:.0f} s)", flush=True)

@torch.no_grad()
def predict(items):
    net.eval(); P = []
    for i in range(0, len(items), 128):
        P.append(torch.sigmoid(net(**enc(items[i:i + 128]))).cpu().numpy())
    return np.concatenate(P)

def f1(p, t, beta=1.0):
    tp = (p & t).sum(); fp = (p & ~t).sum(); fn = (~p & t).sum()
    pr = tp / max(1, tp + fp); rc = tp / max(1, tp + fn)
    return pr, rc, (1 + beta**2) * pr * rc / max(1e-9, beta**2 * pr + rc)

pva = predict([data[i] for i in va]); yva = y[va].astype(bool)
thresholds = {}
for k, name in enumerate(KINDS):
    # F0.5: being right when it says a kind counts more than finding every line of it, since a
    # preference is built from the lines it marks (2026-11-28: on real lines, recall-first
    # thresholds marked plain requests as rules).
    best = max((f1(pva[:, k] >= t, yva[:, k], 0.5)[2], -abs(t - 0.5), t) for t in np.arange(0.3, 0.91, 0.05))
    thresholds[name] = round(float(best[2]), 2)
print("thresholds", thresholds)

def report(label, P, T):
    picks = np.stack([P[:, k] >= thresholds[n] for k, n in enumerate(KINDS)], 1)
    exact = (picks == T).all(1).mean()
    print(f"  {label}: {len(T)} lines, every kind right on {exact:.0%}")
    for k, n in enumerate(KINDS):
        pr, rc, f = f1(picks[:, k], T[:, k])
        print(f"    {n:10} precision {pr:.2f} recall {rc:.2f} F1 {f:.2f} ({int(T[:, k].sum())} lines)")
    none_t = ~T.any(1); none_p = ~picks.any(1)
    pr, rc, f = f1(none_p, none_t)
    print(f"    {'none':10} precision {pr:.2f} recall {rc:.2f} F1 {f:.2f} ({int(none_t.sum())} lines)")
    return picks

report("held back", pva, yva)
pte = predict(tests); yte = Y(tests).astype(bool)
picks = report("tests, all", pte, yte)
for s in sorted({t["set"] for t in tests}):
    ii = [i for i, t in enumerate(tests) if t["set"] == s]
    report(f"tests, {s}", pte[ii], yte[ii])
misses = [dict(before=tests[i]["before"][-80:], text=tests[i]["text"], want=tests[i]["kinds"], got=[n for k, n in enumerate(KINDS) if picks[i, k]])
          for i in range(len(tests)) if (picks[i] != yte[i]).any()]
(H / "work" / "misses.json").write_text(json.dumps(misses, indent=1))
torch.save(net.state_dict(), H / "work" / "model.pt")
(H / "work" / "moments.json").write_text(json.dumps({"kinds": KINDS, "thresholds": thresholds}))
