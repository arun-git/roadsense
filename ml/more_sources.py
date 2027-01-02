"""The 18 extra public datasets of round 3 (December 2026). See README.md for what each one is.

Each add_xxx function reads one dataset and gives its drives to `ex` (an Examples list).
Drives with no trustworthy labels go in as UNSURE. The networks still learn from them what
jolts look like (the warm-up in train.py), but nobody tells them the right answer.
"""
import json
import re
import subprocess
import zipfile

import numpy as np
import pandas as pd
from scipy.signal import butter, sosfiltfilt

import roadsense_data as rd
from roadsense_data import BREAKER, POTHOLE, RATE, SMOOTH, UNSURE

G = 9.81
GIT, ZENODO, KAGGLE, FIGSHARE = "git", "zenodo", "kaggle", "figshare"
# name: (kind, address, fixed commit or file names, only these files are needed)
SOURCES = {
    "pune": (GIT, "anvaysinkar/RoadSense", "afae401b541a10eddf210decd35a969b89275b3a", ["datasets/raw_drives/*"]),
    "delhi": (GIT, "rayidali/Speed-Breaker-Prediction", "2eb2d6553a585d2ed356701f580efe7b07a13bb9", ["Marker.csv"]),
    "indonesia": (GIT, "s-budidarma/dataset-smarphone-sensor-for-road-surface-monitoring",
                  "24e02f08c16e02b31ed44ec9d4c82f2ae1c6b022", ["cars 6 class/*", "motorcycle 6 class labelled/*"]),
    "two_wheeler": (GIT, "Harshit-Soni78/Two-Wheeler-Road-Surface-Classifier",
                    "0453b7922330c9950ec86d9ca0396e968458301c", ["03 Data Preprocessing/Data/*"]),
    "bengaluru": (GIT, "indra-2007/Real-World-Road-Roughness-Pothole-Mapping-IMU-Edge-Vision-Bengaluru-",
                  "30a24ddb8224143523cbc3b026589bea52d489b7", ["csv.zip", "extra_imu/*"]),
    "egypt": (GIT, "haninnader/road-surface-quality-ml", "93b118e72eeaf8974810b357b923dfd0d2d615ea",
              ["final_road_dataset.zip"]),
    "hangzhou": (GIT, "chch-chips/accel-svm-pipeline", "519e1eb79172c080434d91e5afe0bdd3b15100de",
                 ["*/raw_sensor_data.csv"]),
    "driving_profile": (GIT, "vaibhav9518/Driving-Profile", "4b41a5119f6c27c170bf048ad5c468378d1bb9c9",
                        ["Accerometer_data.csv"]),
    "pothole_matlab": (GIT, "aswathselvam/pothole_MATLAB", "f072a51d376431aaedf67614114e4110dc6ae0ae",
                       ["potholeAccelData*.txt"]),
    "eindhoven": (GIT, "thesuacar/road-checker", "ad69226e365239995df9444dcbfc8eb4194d237f",
                  ["data/deployment_data/Accelerometer.csv"]),
    "two_sensors": (GIT, "Vijayaragavan185/Road_Pothole_Detection_And_Reporting_System",
                    "8e1cee6b9d0346d16bdbc83e90b17ee5c472e4c3", ["dataset_online/*"]),
    "louisiana": (ZENODO, "3473175", ["TranSET_18PLSU08_Data.zip"], None),
    "ispra": (ZENODO, "4046765", ["source_data.zip"], None),            # 3.1 GB, the big one
    "boston": (ZENODO, "4386256", None, None),
    "brazil_fox": (ZENODO, "6570972", ["Linear_Acceleration_1.csv", "Linear_Acceleration_2.csv",
                                       "Linear_Acceleration_3.csv"], None),
    "sri_lanka": (KAGGLE, "dinupadevinda/byd-atto-bmi160-imu-driving-events", None, None),
    "speed_breaker_phone": (KAGGLE, "rudhirmahalik/accelerometer-reading-for-speed-breaker", None, None),
    "bangladesh": (FIGSHARE, "https://ndownloader.figshare.com/files/58678312", None, None),
}


# ---------- downloading ----------
def fetch(url, to):
    if not to.exists():
        part = to.with_name(to.name + ".part")
        subprocess.run(["curl", "-fsSL", "-C", "-", "--retry", "5", "-o", str(part), url], check=True)
        part.rename(to)


def unzip(path, folder, only=""):
    with zipfile.ZipFile(path) as z:
        z.extractall(folder, [n for n in z.namelist() if only in n and "__MACOSX" not in n])


def download(name):
    kind, address, pick, only = SOURCES[name]
    folder = rd.HERE / "data" / name
    if (folder / "ready").exists():
        return folder
    folder.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {name} ({address}) ...")
    if kind == GIT:
        git = ["git", "-C", str(folder)]
        subprocess.run([*git, "init", "-q"], check=True)
        subprocess.run([*git, "remote", "add", "origin", f"https://github.com/{address}"], capture_output=True)
        subprocess.run([*git, "fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", pick], check=True)
        subprocess.run([*git, "sparse-checkout", "set", "--no-cone", *only], check=True)
        subprocess.run([*git, "checkout", "-q", "FETCH_HEAD"], check=True)
    elif kind == ZENODO:
        if pick is None:
            fetch(f"https://zenodo.org/api/records/{address}", folder / "record.json")
            pick = [f["key"] for f in json.loads((folder / "record.json").read_text())["files"]]
        for f in pick:
            fetch(f"https://zenodo.org/api/records/{address}/files/{f}/content", folder / f)
    else:
        url = address if kind == FIGSHARE else f"https://www.kaggle.com/api/v1/datasets/download/{address}"
        fetch(url, folder / "all.zip")
        unzip(folder / "all.zip", folder)
    (folder / "ready").touch()
    return folder


# ---------- from any recording to [side, side, up] in g, 50 a second ----------
def pieces(t, a, gap=0.5):
    """Cut a recording where readings are missing. Keep pieces longer than 6 seconds."""
    t, a = np.asarray(t, float), np.asarray(a, float)
    ok = np.isfinite(t) & np.isfinite(a).all(1)
    t, a = t[ok], a[ok]
    ok = np.r_[True, np.diff(t) > 0]
    t, a = t[ok], a[ok]
    cut = np.r_[0, np.flatnonzero(np.diff(t) > gap) + 1, len(t)]
    return [(t[s:e], a[s:e]) for s, e in zip(cut, cut[1:]) if t[e - 1] - t[s] > 6]


def to_50(t, a, rate=None):
    real = 1 / np.median(np.diff(t))
    rate = rate or (max(50, 50 * round(real / 50)) if real > 75 else 50)
    grid = np.arange(t[0], t[-1], 1 / rate)
    x = np.c_[[np.interp(grid, t, a[:, i]) for i in range(3)]].T
    step = rate // 50
    return grid[::step], rd.low_pass(x, rate)[::step]


def by_gravity(a):
    """The average pull is gravity, so it shows which way is up."""
    g = np.median(a, axis=0)
    return rd.turn_upright(a, g) / np.linalg.norm(g)


def by_bounce(a):
    """Gravity was removed by the phone: use the direction of the 1-3 Hz bounce on the springs."""
    b = sosfiltfilt(butter(2, (1, 3), "band", fs=RATE, output="sos"), a, axis=0)
    n = np.linalg.norm(b, axis=1)
    b = b[n > np.quantile(n, 0.95)]
    up = np.linalg.eigh(b.T @ b)[1][:, 2]
    q = rd.turn_upright(a, up) / G
    if ((q[:, 2] - np.median(q[:, 2])) ** 3).mean() < 0:       # hard hits point up
        q = rd.turn_upright(a, -up) / G
    q[:, 2] += 1 - np.median(q[:, 2])
    return q


def stretches(labels, value):
    d = np.diff(np.r_[0, (labels == value).astype(int), 0])
    return zip(np.flatnonzero(d > 0), np.flatnonzero(d < 0))


def at(t, labels, grid):
    return labels[np.clip(np.searchsorted(t, grid), 0, len(labels) - 1)]


def add_unsure(ex, name, group, t, a, upright=by_gravity):
    for tt, aa in pieces(t, a):
        ex.add_drive(name, f"{name}_{group}", upright(to_50(tt, aa)[1]), [], unmarked=UNSURE)


# ---------- datasets with labels we trust ----------
def add_pune(ex):
    """India, hatchback, sedan and SUV. Same parts as ours: ESP32 + MPU6050 + NEO-6M. A passenger pressed keys."""
    kinds = {"POTHOLE": POTHOLE, "BREAKER": BREAKER}
    for f in sorted((download("pune") / "datasets" / "raw_drives").glob("*.txt")):
        rows, marks = [], []
        for line in f.read_text(errors="ignore").splitlines():
            q = line.strip().split(",")
            try:
                if q[0] == "R" and len(q) == 8:
                    rows.append([int(v) for v in q[1:5]])
                elif q[0] == "M":
                    marks.append((int(q[1]) / 1000, q[4]))
            except ValueError:
                pass
        rows = np.array(rows, float)
        for tt, aa in pieces(rows[:, 0] / 1000, rows[:, 1:] / 16384, 2):
            grid, a = to_50(tt, aa)
            spans = [(int((s - 2.5 - grid[0]) * RATE), int((s + 0.4 - grid[0]) * RATE), kinds.get(k)) for s, k in marks]
            ex.add_drive("pune", "pune_" + f.stem, by_gravity(a), [s for s in spans if s[2]],
                         skip=[(s - 50, e + 50) for s, e, k in spans if not k])      # "rough" is neither


def add_delhi(ex):
    """India, Toyota Etios, speed breakers marked. Potholes were not marked, so other jolts are not used."""
    d = pd.read_csv(download("delhi") / "Marker.csv", skipinitialspace=True, skipfooter=1, engine="python").astype(float)
    t = d.iloc[:, 0].to_numpy()
    grid, a = to_50(t, d.iloc[:, 1:4].to_numpy() / G)
    marks = at(t, d.iloc[:, 4].to_numpy(), grid)
    ex.add_drive("delhi", "delhi_etios", by_gravity(a),
                 [(s - 60, e + 20, BREAKER) for s, e in stretches(marks, 1)], unmarked=None)


def add_indonesia(ex):
    """Indonesia, cars and motorcycles. The authors give no key to the codes. We worked it out: our round 2
    model called 71% of car code 1 "pothole" and 69% of code 2 "breaker". Codes 3-5: rough, standing, other."""
    for f in sorted(download("indonesia").glob("*6 class*/*/*")):
        d = pd.read_csv(f, header=None, low_memory=False)
        v = d.iloc[:, [0, 1, 2, 18, 20]].apply(pd.to_numeric, errors="coerce").dropna().to_numpy()
        if (np.diff(v[:, 3]) <= 0).any():
            continue                                   # clock jumps back: labels cannot be placed
        kind = "indonesia_car" if "cars" in str(f) else "indonesia_moto"
        for tt, aa in pieces(v[:, 3] / 1000, v[:, :3] / G):
            grid, a = to_50(tt, aa)
            code = at(v[:, 3] / 1000, v[:, 4], grid)
            ex.add_drive(kind, f"{kind}_{f.stem[:14]}", by_gravity(a),
                         [(s - 5, e + 5, k) for k in (POTHOLE, BREAKER) for s, e in stretches(code, k)],
                         skip=[(s - 55, e + 55) for k in (3, 4, 5) for s, e in stretches(code, k)])


def add_two_wheeler(ex):
    """India, students on scooters: road types, and short clips of speed breakers."""
    root = download("two_wheeler") / "03 Data Preprocessing" / "Data"
    for f in sorted(root.glob("*/*.csv")):
        kind = f.parent.name
        if kind.startswith("Dataset"):
            continue                                   # a second copy of the same files
        d = pd.read_csv(f)
        t, a = (d.Timestamp / 1000).to_numpy(), d[["X_Acc", "Y_Acc", "Z_Acc"]].to_numpy() / G
        new = np.r_[True, np.abs(np.diff(a, axis=0)).sum(1) > 0]
        group = f"two_wheeler_{f.stem.split('_')[0]}_{kind}"
        if "SB" in kind:
            t, a = t[new], a[new]
            ok = np.r_[True, np.diff(t) > 0]
            a = to_50(t[ok], a[ok])[1]
            if len(a) >= 70:
                ex.add_drive("two_wheeler", group, by_gravity(a), [(33, len(a) - 34, BREAKER)], unmarked=None)
        else:
            for tt, aa in pieces(t[new], a[new]):      # Kanker = loose gravel
                ex.add_drive("two_wheeler", group, by_gravity(to_50(tt, aa)[1]), [],
                             unmarked=UNSURE if kind == "Kanker" else SMOOTH)


def add_louisiana(ex):
    """USA, TranSET project, one car, every reading labelled by hand."""
    folder = download("louisiana")
    path = folder / "TranSET_18PLSU08_Data" / "Vibration_Data.xlsx"
    if not path.exists():
        unzip(folder / "TranSET_18PLSU08_Data.zip", folder)
    d, kinds = pd.read_excel(path), {"Pothole": POTHOLE, "Bump": BREAKER}
    for record, q in d.groupby(d.ID.str.replace(r"-\d+$", "", regex=True)):
        t = q.UnixTime.to_numpy()
        for tt, aa in pieces(t, q[["AccX", "AccY", "AccZ"]].to_numpy()):
            grid, a = to_50(tt, aa)
            marks = at(t, q.Label.to_numpy(), grid)
            spans = [(s - 10, e + 10, kinds.get(k)) for k in sorted(set(marks) - {"Normal"}) for s, e in stretches(marks, k)]
            ex.add_drive("louisiana", f"louisiana_{record}", by_gravity(a), [s for s in spans if s[2]],
                         skip=[(s - 50, e + 50) for s, e, k in spans if not k])


def read_ispra(path):
    """A MATLAB table saved in a way Python cannot open directly, so we follow its links by hand."""
    import h5py
    text = lambda o: "".join(map(chr, np.ravel(o[...])))
    with h5py.File(path) as h:
        numbers, names, cars, parts = [], [], [], []
        for link in np.ravel(h["#subsystem#/MCOS"][...]):
            o = h[link]
            if isinstance(o, h5py.Dataset) and o.dtype == object and o.shape in ((10, 1), (17, 1)):
                is_text = h[np.ravel(o[...])[-1]].dtype == np.uint16
                (names if is_text else numbers).append(o) if o.shape[0] == 10 else (parts if is_text else cars).append(o)
        column = [text(h[x[0]]) for x in names[0]]
        part = [text(h[x[0]]) for x in parts[0]]
        where = []
        for car, o in enumerate(cars):
            for k in range(17):
                laps = h[o[k, 0]]
                if laps.dtype == object:
                    for lap, link in enumerate(np.ravel(laps[...])):
                        where.append((int(np.ravel(h[link][...])[4]), car, lap, k))
        for (_, car, lap, k), o in zip(sorted(where), numbers):
            yield car, lap, k, part[k], np.array([np.ravel(h[o[column.index(c), 0]][...])
                                                  for c in ("Time", "AccX", "AccY", "AccZ")]).T


def add_ispra(ex):
    """Italy, 12 vehicles, 20 laps each of a research campus with 3 speed bumps (EU Joint Research Centre)."""
    folder, name = download("ispra"), "source_data/final_250_squeezed.mat"
    if not (folder / name).exists():
        unzip(folder / "source_data.zip", folder, only=name)
    cars = {}
    for car, lap, k, part, x in sorted(read_ispra(folder / name), key=lambda r: r[:3]):
        x = x[np.isfinite(x).all(1)]
        if part == "Start" or len(x) < 100 or x[-1, 0] - x[0, 0] < 1:
            continue
        t, i = np.unique(x[:, 0], return_index=True)
        a = to_50(t, x[i, 1:], rate=200)[1]
        done, marks = cars.setdefault(car, ([], []))
        n = sum(map(len, done))
        if "Bump" in part:                             # the hardest hit of this part is the bump
            top = int(np.abs(a[:, 2] - 1).argmax())
            marks.append((n + top, n + max(0, top - 100), n + min(len(a), top + 100)))
        done.append(a)
    for car, (done, marks) in cars.items():
        ex.add_drive("ispra", f"ispra_car{car + 1}", by_gravity(np.concatenate(done)),
                     [(p - 15, p + 15, BREAKER) for p, _, _ in marks], skip=[(s - 50, e + 50) for _, s, e in marks])


# ---------- real drives without labels we can use ----------
def add_unlabelled(ex, name):
    root = download(name)
    if name == "bengaluru":        # scooter; marked "mostly smooth", but its own camera saw potholes there
        if not (root / "imu_csv").exists():
            unzip(root / "csv.zip", root, only="imu_csv/")
        for f in sorted([*root.glob("imu_csv/*.csv"), *root.glob("extra_imu/*.csv")]):
            d = pd.read_csv(f)
            add_unsure(ex, name, f.stem[-4:], d.timestamp_ms / 1000, d[["ax", "ay", "az"]] / G)
    elif name == "egypt":          # 80 one-minute recordings, 4 phones
        if not (root / "final_road_dataset.csv").exists():
            unzip(root / "final_road_dataset.zip", root)
        d = pd.read_csv(root / "final_road_dataset.csv")
        for k, q in d.groupby((d.seconds_elapsed.diff() < 0).cumsum()):
            for tt, aa in pieces(q.seconds_elapsed, q[["x", "y", "z"]]):
                add_unsure(ex, name, k, tt[50:], aa[50:], by_bounce)
    elif name == "hangzhou":       # China; labels are only "bigger than 12 m/s2"
        for f in sorted(root.glob("*/raw_sensor_data.csv")):
            if "mock" not in f.parent.name:
                d = pd.read_csv(f)
                d = d[d.sensor_type.str.contains("ccel")]
                add_unsure(ex, name, f.parent.name, d.timestamp / 1000, d[["acc_x", "acc_y", "acc_z"]] / G)
    elif name == "driving_profile":
        d = pd.read_csv(root / "Accerometer_data.csv")
        add_unsure(ex, name, 1, d.Time, d[["X", "Y", "Z"]] / G)
    elif name == "pothole_matlab":
        d = pd.read_csv(next(root.glob("potholeAccelData*.txt")), sep=" ", header=None)
        add_unsure(ex, name, 1, d[0] / 1000, d[[1, 2, 3]] / G)
    elif name == "eindhoven":      # Netherlands, bicycle
        d = pd.read_csv(root / "data" / "deployment_data" / "Accelerometer.csv")
        add_unsure(ex, name, 1, d.seconds_elapsed, d[["x", "y", "z"]], by_bounce)
    elif name == "two_sensors":    # an MPU on each side of one vehicle
        for f in sorted(root.glob("dataset_online/*/sensor_*.csv")):
            rows = []
            for line in f.read_text(errors="ignore").splitlines():
                try:
                    d = json.loads(line)
                    rows.append((d["t"] / 1000, d["ax"], d["ay"], d["az"]))
                except (ValueError, KeyError):
                    pass
            r = np.array(rows)
            r = r[np.argsort(r[:, 0], kind="stable")]
            for tt, aa in pieces(r[:, 0], r[:, 1:]):
                ex.add_drive(name, f"{name}_{f.parent.name[-1]}{f.stem}", by_gravity(to_50(tt, aa, 100)[1]), [],
                             unmarked=UNSURE)
    elif name == "boston":         # Massachusetts, 2 phones, 7 hours
        import scipy.io
        for f in sorted(root.glob("[04]*-*.mat")):
            m = scipy.io.loadmat(f)
            add_unsure(ex, name, f.stem[:4] + f.stem[-16:], m["t"].ravel(), np.c_[m["x"], m["y"], m["z"]] / G)
    elif name == "brazil_fox":     # VW Fox
        for f in sorted(root.glob("Linear_*.csv")):
            d = pd.read_csv(f)
            add_unsure(ex, name, f.stem[-1], d.iloc[:, 0], d.iloc[:, 1:4], by_bounce)
    elif name == "sri_lanka":      # BYD Atto, BMI160 at 20 a second
        for f in sorted(root.glob("*/data/raw/*/*.csv")):
            d = pd.read_csv(f)
            add_unsure(ex, name, f.stem, np.arange(len(d)) * 0.05, d[["acc_x", "acc_y", "acc_z"]] / G)
    elif name == "speed_breaker_phone":
        for f in sorted(root.glob("*.csv")):
            d = pd.read_csv(f)
            if d.seconds_elapsed.diff().median() < 0.03:
                add_unsure(ex, name, f.stem[-1], d.seconds_elapsed, d[["x", "y", "z"]], by_bounce)
    elif name == "bangladesh":     # RoadSens-4M; most of its labels do not match the shaking
        for f in sorted(root.rglob("*.csv")):
            d = pd.read_csv(f, low_memory=False)
            if "accelerometer_x" in d:
                a = d[[f"accelerometer_{c}" for c in "xyz"]].to_numpy(float) + d[[f"gravity_{c}" for c in "xyz"]].to_numpy(float)
                add_unsure(ex, name, re.sub(r"\W+", "", f.stem), d.seconds_elapsed, a / G)


LABELLED = [add_pune, add_delhi, add_indonesia, add_two_wheeler, add_louisiana, add_ispra]
UNLABELLED = ["bengaluru", "bangladesh", "boston", "hangzhou", "two_sensors", "egypt", "brazil_fox", "sri_lanka",
              "eindhoven", "driving_profile", "speed_breaker_phone", "pothole_matlab"]


def add_all(ex):
    """Adds everything. A dataset that cannot be downloaded is left out, with a loud message."""
    missing = []
    for add in LABELLED + UNLABELLED:
        name = add if isinstance(add, str) else add.__name__[4:]
        try:
            add_unlabelled(ex, name) if isinstance(add, str) else add(ex)
        except (subprocess.CalledProcessError, OSError, zipfile.BadZipFile) as problem:
            print(f"!!! {name} is missing, the model will be a little different: {problem}")
            missing.append(name)
    return missing
