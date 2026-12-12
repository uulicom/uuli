# The ask reader: a light head on the vectors Uuli's embedding model already makes. One yes-or-no
# per kind (ask, promise, moved, called_off), logistic regression or a small MLP, picked on
# out-of-fold scores over the generated lines. The shared model is not touched.
#
# Thresholds are set on those out-of-fold scores, never on the hand tests: each kind's threshold is
# lowered in turn, the step that finds the most kinds per wrong flag first, while the share of
# lines with nothing for the user that get flagged stays under the patterns' own share on the same
# lines (times MARGIN). That is the bar: no more of other people's lines leave than today.
#
# uv run --with scikit-learn --with numpy python train.py [embedder]
# Reads work/vectors-<embedder>.json, data/lines.json and data/patterns-lines.json (what the patterns,
# now gone from the app, flagged in each line, as recorded on 2026-12-08).
# Writes work/asks-<embedder>.json (the head) and prints what it measured.
import json
import sys
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedKFold
from sklearn.neural_network import MLPClassifier

HERE = Path(__file__).parent
EMBEDDER = sys.argv[1] if len(sys.argv) > 1 else "multilingual-e5-small"
KINDS = ["ask", "promise", "moved", "called_off"]
MARGIN = float(__import__("os").environ.get("MARGIN", "0.75"))
SEED = 7

vec = json.loads((HERE / "work" / f"vectors-{EMBEDDER}.json").read_text())
lines = json.loads((HERE / "data" / "lines.json").read_text())
pat = json.loads((HERE / "data" / "patterns-lines.json").read_text())
X = np.array(vec["lines"], dtype=np.float32)
Y = np.array([[k in l["kinds"] for k in KINDS] for l in lines], dtype=int)
FROM_ME = np.array([l["from"] == "me" for l in lines])
LANG = np.array([l["lang"] for l in lines])
assert len(X) == len(lines) == len(pat)


def for_user(Yk, me=None):
    """What a line holds for the user: their ask from someone else, their own promise, any change."""
    me = FROM_ME if me is None else me
    out = Yk.copy()
    out[:, 0] &= ~me
    out[:, 1] &= me
    return out


TRUE_U = for_user(Y.astype(bool))
NONE_U = ~TRUE_U.any(1)
PAT_U = np.array([[k in p for k in KINDS] for p in pat], dtype=bool)
PAT_FF = (PAT_U.any(1) & NONE_U).sum() / NONE_U.sum()


def oof(make):
    """Out-of-fold scores: every line scored by a model that never saw it."""
    P = np.zeros(Y.shape, dtype=np.float64)
    strat = Y @ (2 ** np.arange(len(KINDS))) * 2 + FROM_ME
    for tr, te in StratifiedKFold(5, shuffle=True, random_state=SEED).split(X, strat):
        P[te] = make().fit(X[tr], Y[tr]).predict_proba(X[te])
    return P


def rates(P, th):
    flag = for_user(P >= th)
    hit = (flag & TRUE_U).any(1)
    real = TRUE_U.any(1)
    return hit[real].mean(), (flag.any(1) & NONE_U).sum() / NONE_U.sum()


def thresholds(P, budget):
    """Greedy: lower one kind's threshold at a time, to whichever lower value finds the most kinds
    per wrong flag added, while the wrong flags stay within the budget."""
    th = np.full(len(KINDS), 0.99)
    steps = np.round(np.arange(0.98, 0.04, -0.01), 2)
    while True:
        r0, f0 = rates(P, th)
        best = None
        for k in range(len(KINDS)):
            for v in steps[steps < th[k]]:
                t = th.copy()
                t[k] = v
                r, f = rates(P, t)
                if f > budget or r <= r0:
                    continue
                gain = (r - r0) / max(f - f0, 1e-4)
                if best is None or gain > best[0]:
                    best = (gain, t)
        if best is None:
            return th
        th = best[1]


class Logistic:
    def __init__(self, C):
        self.C = C

    def fit(self, X, Y):
        self.m = [
            LogisticRegression(C=self.C, max_iter=3000, class_weight="balanced").fit(X, Y[:, k])
            for k in range(Y.shape[1])
        ]
        return self

    def predict_proba(self, X):
        return np.stack([m.predict_proba(X)[:, 1] for m in self.m], 1)

    def export(self):
        return {
            "type": "logistic",
            "weights": [[round(float(w), 6) for w in m.coef_[0]] for m in self.m],
            "bias": [round(float(m.intercept_[0]), 6) for m in self.m],
        }


class Mlp:
    def __init__(self, hidden, alpha):
        self.hidden, self.alpha = hidden, alpha

    def fit(self, X, Y):
        self.m = MLPClassifier(
            hidden_layer_sizes=(self.hidden,),
            alpha=self.alpha,
            max_iter=400,
            early_stopping=True,
            random_state=SEED,
        ).fit(X, Y)
        return self

    def predict_proba(self, X):
        return self.m.predict_proba(X)

    def export(self):
        W1, W2 = self.m.coefs_
        b1, b2 = self.m.intercepts_
        r = lambda a: [[round(float(x), 6) for x in row] for row in a]
        return {
            "type": "mlp",
            "hidden": {"weights": r(W1.T), "bias": [round(float(x), 6) for x in b1]},
            "weights": r(W2.T),
            "bias": [round(float(x), 6) for x in b2],
        }


budget = PAT_FF * MARGIN
print(f"{len(lines)} lines, {NONE_U.sum()} with nothing for the user; patterns flag {PAT_FF:.3f} of those")
pr, pf = rates(PAT_U.astype(float), np.full(len(KINDS), 0.5))
print(f"patterns: found {pr:.3f}, wrong {pf:.3f}; budget {budget:.3f}")

candidates = {f"logistic C={c}": (lambda c=c: Logistic(c)) for c in [1, 4, 16, 64, 256]}
candidates.update(
    {f"mlp {h} a={a}": (lambda h=h, a=a: Mlp(h, a)) for h in [256] for a in [1e-4]}
)
best = None
for name, make in candidates.items():
    P = oof(make)
    th = thresholds(P, budget)
    r, f = rates(P, th)
    print(f"{name}: found {r:.3f}, wrong {f:.3f}, thresholds {dict(zip(KINDS, th.round(2)))}")
    if best is None or r > best[1]:
        best = (name, r, f, th, make, P)

name, r, f, th, make, P = best
print(f"picked {name}")
for lang in sorted(set(LANG)):
    m = LANG == lang
    flag = for_user(P[m] >= th, FROM_ME[m])
    real = TRUE_U[m].any(1)
    none = NONE_U[m]
    pflag = PAT_U[m]
    print(
        f"  {lang}: reader found {(flag & TRUE_U[m]).any(1)[real].mean():.2f} wrong {(flag.any(1) & none).sum()}/{none.sum()}"
        f" | patterns found {(pflag & TRUE_U[m]).any(1)[real].mean():.2f} wrong {(pflag.any(1) & none).sum()}/{none.sum()}"
    )

model = make().fit(X, Y)
head = {
    "version": 1,
    "embedder": EMBEDDER,
    "kinds": KINDS,
    "thresholds": {k: round(float(t), 2) for k, t in zip(KINDS, th)},
    "lines": len(lines),
    "picked": name,
    "measured": {
        "found": round(float(r), 3),
        "wrong": round(float(f), 3),
        "patterns_found": round(float(pr), 3),
        "patterns_wrong": round(float(pf), 3),
    },
    **model.export(),
}
out = HERE / "work" / f"asks-{EMBEDDER}.json"
out.write_text(json.dumps(head))
print(f"wrote {out} ({out.stat().st_size // 1024} KB)")
