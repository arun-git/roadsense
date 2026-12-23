"""Train the RoadSense jolt classifier: smooth road, pothole or speed breaker.

    python ml/train.py                       public data only
    python ml/train.py ml/recordings/*.csv   public data + your own rides (from record.py)

Prints honest test scores, then writes ml/pothole_model.h for the ESP32.

Public data: M. R. Carlos et al., "Evaluation of Detection Approaches for Road
Anomalies Based on Accelerometer Readings", IEEE T-ITS 2018,
https://github.com/ricardo-carlos/SVMZ (downloaded on first run, not copied into our repo).
"""
import csv
import glob
import json
import subprocess
import sys
import warnings
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

# scikit-learn is renaming the C setting; both names give the same model.
warnings.filterwarnings("ignore", category=FutureWarning, module="sklearn")

HERE = Path(__file__).parent
DATA = HERE / "data" / "SVMZ"
CLASSES = ["smooth", "pothole", "breaker"]
# Spanish labels: Bache = pothole, Bordo = speed bump, Boyas = metal road studs
PUBLIC_LABELS = {"Normal": 0, "Bache": 1, "Bordo": 2, "Boyas": 2}
RATE = 50    # samples per second
WIN = 64     # samples the model looks at: 1.28 s around the biggest jolt


def cut_window(a):
    """64 samples of [x, y, z] (in g) around the biggest vertical jolt."""
    peak = int(np.abs(a[:, 2] - 1).argmax())
    start = max(0, min(peak - WIN // 2, len(a) - WIN))
    w = a[start:start + WIN]
    return np.pad(w, ((0, WIN - len(w)), (0, 0)), mode="edge")


def features(w):
    """Turn a window into 20 numbers. pothole_model.h does the same sums in the same order."""
    z = w[:, 2] - 1                       # 0 = just gravity
    az, step = np.abs(z), np.abs(np.diff(z))
    slow = np.convolve(z, np.ones(5) / 5, "same")   # the slow rocking
    fast = z - slow                                 # the sharp rattle
    side = w[:, :2] - w[:, :2].mean(axis=0)
    h = np.hypot(side[:, 0], side[:, 1])            # sideways / forward shake
    return [
        z.max(), z.min(), az.max(), z.std(), az.mean(), step.max(), step.mean(),
        (az > 0.15).mean(), (az > 0.30).mean(), (z[1:] * z[:-1] < 0).mean(),
        (z.argmax() - z.argmin()) / WIN, z.max() + z.min(),
        slow.max(), slow.min(), slow.std(), fast.std(),
        h.max(), h.mean(), h.std(), h.max() / (az.max() + 0.05),
    ]


def load_public():
    """One row per UNIQUE clip. The dataset reuses 240 clips 5,024 times across its
    training and test files, so its own split would test on clips already seen."""
    if not DATA.exists():
        DATA.parent.mkdir(exist_ok=True)
        subprocess.run(["git", "clone", "--depth", "1",
                        "https://github.com/ricardo-carlos/SVMZ", str(DATA)], check=True)
    clips = {}
    for f in sorted(glob.glob(str(DATA / "Caminos" / "T*" / "*.json"))):
        d = json.load(open(f, encoding="utf-8"))
        a = np.c_[d["rot_acc_x"], d["rot_acc_y"], d["rot_acc_z"]] / 9.81
        pos = 0
        for m in d["metadata"]["samples"]:
            clips.setdefault(m["sample_uuid"], (a[pos:pos + m["length"]], m))
            pos += m["length"]
    X = [features(cut_window(a)) for a, _ in clips.values()]
    y = [PUBLIC_LABELS[m["type"]] for _, m in clips.values()]
    vehicle = [m["vehicle"] for _, m in clips.values()]
    return np.array(X), np.array(y), np.array(vehicle)


def load_recording(path):
    """Read a CSV from record.py. A key press marks a jolt in the 3 seconds before it."""
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    a = np.array([[float(r["ax"]), float(r["ay"]), float(r["az"])] for r in rows])
    marks = [(i, r["label"]) for i, r in enumerate(rows) if r["label"]]
    X, y = [], []
    for i, label in marks:
        start = max(0, i - 3 * RATE)
        peak = start + int(np.abs(a[start:i + 1, 2] - 1).argmax())
        around = a[max(0, peak - WIN // 2):peak + WIN // 2]
        X.append(features(cut_window(around)))
        y.append(CLASSES.index(label))
    # Everything far from a key press is "smooth". Take the biggest jolt in each 4 s piece.
    for start in range(0, len(a) - 4 * RATE + 1, 4 * RATE):
        end = start + 4 * RATE
        if all(i < start - RATE or i > end + 4 * RATE for i, _ in marks):
            X.append(features(cut_window(a[start:end])))
            y.append(0)
    return np.array(X).reshape(-1, 20), np.array(y, dtype=int)


def new_model():
    return make_pipeline(StandardScaler(),
                         LogisticRegression(C=0.3, class_weight="balanced", max_iter=2000))


def report(title, y, p):
    print(f"\n{title}  ({len(y)} jolts, {(y == p).mean():.0%} right)")
    print("  really \\ model said " + "".join(f"{c:>9}" for c in CLASSES))
    for i, c in enumerate(CLASSES):
        print(f"  {c:<21}" + "".join(f"{((y == i) & (p == j)).sum():>9}" for j in range(3)))


def leave_one_out(X, y, group, extra=None):
    """Hide one vehicle (or ride), train on the rest, test on the hidden one. Repeat."""
    p = np.zeros(len(y), dtype=int)
    for g in np.unique(group):
        train = group != g
        Xt, yt = X[train], y[train]
        if extra is not None:
            Xt, yt = np.vstack([Xt, extra[0]]), np.r_[yt, extra[1]]
        p[~train] = new_model().fit(Xt, yt).predict(X[~train])
    return p


def export(model, path):
    scale, lr = model[0], model[1]
    # Fold the scaling into the weights so the ESP32 only multiplies and adds.
    w = lr.coef_ / scale.scale_
    b = lr.intercept_ - (w * scale.mean_).sum(axis=1)
    arr = lambda v: ", ".join(f"{x:.7g}f" for x in v)
    weights = ",\n  ".join("{" + arr(r) + "}" for r in w)
    template = (HERE / "pothole_model.h.template").read_text()
    path.write_text(template.replace("@WEIGHTS@", weights).replace("@BIAS@", arr(b)))
    print(f"\nWrote {path}")


def main(paths):
    X, y, vehicle = load_public()
    report("PUBLIC DATA, tested on vehicles the model never saw", y, leave_one_out(X, y, vehicle))
    if paths:
        rides = [load_recording(p) for p in paths]
        Xo, yo = np.vstack([r[0] for r in rides]), np.concatenate([r[1] for r in rides])
        ride = np.concatenate([[i] * len(r[1]) for i, r in enumerate(rides)])
        report("YOUR RIDES, model trained on public data only", yo, new_model().fit(X, y).predict(Xo))
        if len(paths) >= 2:
            report("YOUR RIDES, public data + your other rides", yo, leave_one_out(Xo, yo, ride, (X, y)))
        else:
            print("\nRecord at least 2 rides to test on a ride the model never saw.")
        X, y = np.vstack([X, Xo]), np.r_[y, yo]
    export(new_model().fit(X, y), HERE / "pothole_model.h")


if __name__ == "__main__":
    main(sys.argv[1:])
