"""Turns road recordings into training examples, the same way the ESP32 will see them.

1. Every recording becomes [side, side, up] in g, 50 readings a second (up = 1 when still).
2. A jolt is "bigger than 0.12 g AND 3.5 times this vehicle's usual shaking".
   A rattly bus and a smooth car get different limits.
3. The model sees the 64 readings (1.28 s) around the jolt, plus the usual shaking level.

On a drive with marked hazards, every other jolt becomes a "smooth" example: the model learns to ignore it.
On a drive with no labels we can trust, jolts are UNSURE and only used for the warm-up in train.py.
"""
import csv
import json
import re
import subprocess
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.signal import butter, lfilter, sosfiltfilt

SMOOTH, POTHOLE, BREAKER, UNSURE = 0, 1, 2, -1
CLASSES = ["smooth", "pothole", "breaker"]
RATE, WIN, HALF = 50, 64, 32
MIN_JOLT, TIMES_USUAL = 0.12, 3.5      # also in pothole_model.h.template
BG_KEEP = 1 - 2 / 1001                 # memory of the "usual shaking" average, about 10 s
BG_LAG = 25                            # look half a second back, so a jolt does not hide itself

HERE = Path(__file__).parent
# Public recordings. Downloaded, never copied into our repo. Commits are fixed so results repeat.
SOURCES = {
    "svmz": ("https://github.com/ricardo-carlos/SVMZ", "d23e770a752b0c9855e313ed8c9ba2c6eaccaf00"),
    "vermont": ("https://github.com/scramer27/road_surface_classification", "9f34adf30d28c1b6196ae1b9fd16b5cb75f93bad"),
    "india": ("https://github.com/VishalSingh25/Pothole-Project", "8c2cf6e90fdb720e9c218b5ef1181cb6ea5010ae"),
}


def download(name):
    url, commit = SOURCES[name]
    folder = HERE / "data" / name
    if not (folder / ".git" / "FETCH_HEAD").exists():
        folder.mkdir(parents=True, exist_ok=True)
        print(f"Downloading {url} ...")
        for cmd in (["init", "-q"], ["fetch", "-q", "--depth", "1", url, commit],
                    ["checkout", "-q", "FETCH_HEAD"]):
            subprocess.run(["git", "-C", str(folder), *cmd], check=True)
    return folder


# ---------- signal helpers ----------
def low_pass(a, rate):
    """Like the MPU6050's own 21 Hz filter."""
    return sosfiltfilt(butter(2, 20, fs=rate, output="sos"), a, axis=0)


def turn_upright(a, up):
    """Rotate readings so the third column points along `up`."""
    up = up / np.linalg.norm(up)
    s1 = np.cross(up, [1, 0, 0] if abs(up[0]) < 0.8 else [0, 1, 0])
    s1 /= np.linalg.norm(s1)
    return np.c_[a @ s1, a @ np.cross(up, s1), a @ up]


def usual_shaking(z):
    """Running average of |z - 1|, using only the past."""
    x = np.abs(z - 1)
    avg = lfilter([1], [1, -BG_KEEP], x) / lfilter([1], [1, -BG_KEEP], np.ones(len(x)))
    return np.maximum(np.r_[np.full(BG_LAG, avg[0]), avg[:-BG_LAG]], 0.01)


def find_jolts(z, bg):
    size, jolts, i = np.abs(z - 1), [], HALF
    limit = np.maximum(MIN_JOLT, TIMES_USUAL * bg)
    while i + HALF <= len(z):
        if size[i] > limit[i]:
            peak = i + int(size[i:i + HALF].argmax())
            if peak + HALF > len(z):
                break
            jolts.append(peak)
            i = peak + RATE            # one second pause: one pothole, not ten
        else:
            i += 1
    return jolts


# ---------- examples ----------
class Examples:
    """A growing list of windows with their label, source and vehicle/drive."""

    def __init__(self):
        self.w, self.bg, self.y, self.src, self.group = [], [], [], [], []

    def add(self, src, group, label, window, bg):
        self.w.append(window.astype(np.float32))
        self.bg.append(bg)
        self.y.append(label)
        self.src.append(src)
        self.group.append(group)

    def add_drive(self, src, group, a, events, skip=(), unmarked=SMOOTH):
        """events: (from, to, label) in readings. Every other jolt gets the label `unmarked` (None: not used)."""
        bg = usual_shaking(a[:, 2])
        jolts, size = find_jolts(a[:, 2], bg), np.abs(a[:, 2] - 1)
        busy = list(skip)
        for start, end, label in events:
            if start < HALF or end > len(a) - HALF - 1 or end <= start:
                continue
            inside = [j for j in jolts if start <= j <= end]
            peak = max(inside, key=lambda j: size[j]) if inside else start + int(size[start:end].argmax())
            self.add(src, group, label, a[peak - HALF:peak + HALF], bg[peak])
            busy.append((start - 75, end + 75))
        if unmarked is not None:
            for j in jolts:
                if not any(s <= j <= e for s, e in busy):
                    self.add(src, group, unmarked, a[j - HALF:j + HALF], bg[j])

    def arrays(self):
        return (np.array(self.w), np.array(self.bg, dtype=np.float32), np.array(self.y),
                np.array(self.src), np.array(self.group))


def add_svmz(ex):
    """Mexico, phones in 5 vehicles (Carlos et al., IEEE T-ITS 2018), plus metal road studs."""
    root = download("svmz") / "Caminos"
    read = lambda d: low_pass(np.c_[d["rot_acc_x"], d["rot_acc_y"], d["rot_acc_z"]] / 9.81, RATE)
    labels = {"Normal": SMOOTH, "Bache": POTHOLE, "Bordo": BREAKER, "Boyas": BREAKER}
    clips = {}   # the dataset repeats 240 clips 5,024 times: keep one of each
    for f in sorted(root.glob("T*/*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        a, pos = read(d), 0
        for m in d["metadata"]["samples"]:
            clips.setdefault(m["sample_uuid"], (m, a[pos:pos + m["length"]]))
            pos += m["length"]
    shaking = defaultdict(list)
    for m, a in clips.values():
        shaking[m["vehicle"]].append(np.abs(a[:, 2] - 1).mean())
    for m, a in clips.values():
        a = np.pad(a, ((0, max(0, WIN - len(a))), (0, 0)), mode="edge")
        peak = min(max(int(np.abs(a[:, 2] - 1).argmax()), HALF), len(a) - HALF)
        ex.add("svmz", m["vehicle"], labels[m["type"]], a[peak - HALF:peak + HALF],
               np.percentile(shaking[m["vehicle"]], 30))
    for f in sorted(root.glob("datos_speed/*/*/*.json")):
        d = json.loads(f.read_text(encoding="utf-8"))
        driver = "numbered" if f.name[0].isdigit() else f.name.split("_")[0]
        ex.add_drive("studs", "studs_" + driver, read(d),
                     [(e["start"] - 10, e["end"] + 10, BREAKER) for e in d["anomalies"]], unmarked=None)


def add_vermont(ex):
    """USA, one car, 4 drives, a passenger pressed a key (S. Cramer, 2026)."""
    for folder in sorted((download("vermont") / "data" / "input_data").glob("test_*")):
        path = next(folder.glob("acceleration_*.csv"))
        d, marks = pd.read_csv(path), pd.read_csv(next(folder.glob("labels_*.csv")))
        # The file name holds the time the recording ended (local time, UTC-4).
        ended = datetime.strptime(re.search(r"_(.+)\.csv", path.name)[1], "%Y-%m-%d_%H-%M-%S")
        began = ended + timedelta(hours=4) - timedelta(seconds=float(d.time.max()))
        when = pd.to_datetime(marks.wall_clock_time, utc=True).dt.tz_localize(None)
        t = ((when - began).dt.total_seconds() - d.time.iloc[0]).to_numpy()
        grid = np.arange(d.time.iloc[0], d.time.iloc[-1], 0.01)
        a = low_pass(np.c_[[np.interp(grid, d.time, d[c]) for c in ("ax", "ay", "az")]].T, 100)[::2]
        # Gravity is not in the file. The car bounces on its springs up and down, so the
        # direction of the strongest 1-3 Hz bounce is "up".
        bounce = sosfiltfilt(butter(2, (1, 3), "band", fs=RATE, output="sos"), a, axis=0)
        n = np.linalg.norm(bounce, axis=1)
        big = bounce[n > np.quantile(n, 0.98)]
        up = np.linalg.eigh(big.T @ big)[1][:, 2]
        a = turn_upright(a, up * np.sign(up[1])) / 9.81
        a[:, 2] = 1 - a[:, 2]          # iPhones report the opposite sign
        kind = {"POTHOLE": POTHOLE, "SPEEDBUMP": BREAKER}
        # People press late: the jolt comes about 1 second before the key press.
        events = [(int((s - 2.2) * RATE), int((s + 0.2) * RATE), kind[k])
                  for s, k in zip(t, marks.event_type) if k in kind]
        ex.add_drive("vermont", "vermont_" + folder.name[-1], a, events,
                     skip=[(-1e9, t.min() * RATE), (t.max() * RATE, 1e9)])


def read_india(path):
    d = pd.read_csv(path)[["Ax", "Ay", "Az"]].to_numpy() / 9.81
    d = d[np.r_[True, np.abs(np.diff(d, axis=0)).sum(1) > 0]]   # drop repeated rows
    d = d[np.abs(d).sum(1) > 0.1]
    a = turn_upright(d, np.median(d, axis=0))
    a[:, 2] /= np.median(a[:, 2])
    return low_pass(a, RATE)


def add_india(ex):
    """India, drives on roads labelled plain (V. Singh, 2019). Every jolt here is "smooth"."""
    for f in sorted((download("india") / "data" / "plain_road").glob("*.csv")):
        ex.add_drive("india", "india_" + f.stem, read_india(f), [])


def add_own_ride(ex, path):
    """A CSV from record.py. A key press marks the biggest jolt in the 3 seconds before it."""
    with open(path, newline="") as f:
        rows = list(csv.DictReader(f))
    a = np.array([[float(r["ax"]), float(r["ay"]), float(r["az"])] for r in rows])
    events = [(i - 3 * RATE, i + 10, CLASSES.index(r["label"])) for i, r in enumerate(rows) if r["label"]]
    ex.add_drive("own", "own_" + Path(path).stem, a, events)
