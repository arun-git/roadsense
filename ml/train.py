"""Train the RoadSense jolt model: smooth road, pothole or speed breaker.

    python ml/train.py                       public data only (a few minutes)
    python ml/train.py ml/recordings/*.csv   public data + your own rides (from record.py)

Prints test scores on vehicles the model never saw, then writes ml/pothole_model.h.
"""
import sys
from pathlib import Path

import numpy as np
import torch
from torch import nn

import roadsense_data as data

HERE = Path(__file__).parent
NETS = 5                 # five small networks vote together
# Best settings out of the 289 versions we compared in December 2026
EPOCHS, BATCH, LEARN_RATE = 40, 128, 0.01
CHANNELS = [5, 16, 32, 32, 32]
# Never used while we compared models: one vehicle, one stud recorder, two drives from each country
EXAM = {"chevy_dr_martinez", "studs_ricardo", "vermont_3", "vermont_4", "india_3", "india_4"}


def model_input(w, bg):
    """5 signals: up-down and sideways shake, in g and compared with the usual shaking."""
    z = w[:, :, 2] - 1
    side = w[:, :, :2] - w[:, :, :2].mean(1, keepdim=True)
    h = torch.sqrt((side ** 2).sum(2) + 1e-8)
    b = bg[:, None]
    return torch.stack([z * 5, h * 5, z / b / 6, h / b / 6, (torch.log(b) * 0.5 + 1.5).expand_as(z)], 1)


class Net(nn.Module):
    def __init__(self):
        super().__init__()
        self.conv = nn.ModuleList(nn.Conv1d(a, b, 3, padding=1) for a, b in zip(CHANNELS, CHANNELS[1:]))
        self.norm = nn.ModuleList(nn.BatchNorm1d(c) for c in CHANNELS[1:])
        self.drop, self.out = nn.Dropout(0.1), nn.Linear(2 * CHANNELS[-1], 3)

    def forward(self, x):
        for conv, norm in zip(self.conv, self.norm):
            x = nn.functional.max_pool1d(torch.relu(norm(conv(x))), 2)
        return self.out(self.drop(torch.cat([x.mean(2), x.amax(2)], 1)))


def vary(w, bg):
    """Make each example a bit different every time: speed, timing, strength, noise."""
    n, size, _ = w.shape
    stretch = 1 + (torch.rand(n, 1) - 0.5) * 0.5
    shift = (torch.rand(n, 1) - 0.5) * 12
    x = ((torch.arange(size) - size / 2) * stretch + size / 2 + shift).clamp(0, size - 1.001)
    i = x.long()
    part, i = (x - i)[..., None], i[..., None].expand(-1, -1, 3)
    w = w.gather(1, i) * (1 - part) + w.gather(1, i + 1) * part
    strength = torch.exp(torch.randn(n, 1) * 0.2)
    up = (w[:, :, 2] - 1) * strength + 1
    w = torch.cat([w[:, :, :2] * strength[..., None], up[..., None]], 2)
    w = w + torch.randn_like(w) * 0.15 * bg[:, None, None]
    return w, bg * strength[:, 0] * torch.exp(torch.randn(n) * 0.15)


def fairness_weights(y, src):
    """Each class counts the same, and inside a class each source counts the same."""
    w = np.zeros(len(y))
    for c in np.unique(y):
        here = np.unique(src[y == c])
        for s in here:
            m = (y == c) & (src == s)
            w[m] = 1 / m.sum() / len(here)
    return torch.tensor(w / w.mean(), dtype=torch.float32)


def train_net(w, bg, y, src, seed):
    torch.manual_seed(seed)
    weight = fairness_weights(y, src)
    w, bg, y = torch.tensor(w), torch.tensor(bg), torch.tensor(y)
    net = Net()
    opt = torch.optim.AdamW(net.parameters(), LEARN_RATE, weight_decay=0.05)
    steps = EPOCHS * -(-len(y) // BATCH)
    plan = torch.optim.lr_scheduler.OneCycleLR(opt, LEARN_RATE, total_steps=steps)
    for _ in range(EPOCHS):
        for pick in torch.randperm(len(y)).split(BATCH):
            if len(pick) < 8:
                pick = torch.randint(0, len(y), (BATCH,))
            out = net(model_input(*vary(w[pick], bg[pick])))
            loss = nn.functional.cross_entropy(out, y[pick], reduction="none", label_smoothing=0.05)
            opt.zero_grad()
            (loss * weight[pick]).mean().backward()
            opt.step()
            plan.step()
    return net.eval()


def train(w, bg, y, src):
    return [train_net(w, bg, y, src, seed) for seed in range(NETS)]


def predict(nets, w, bg):
    with torch.no_grad():
        x = model_input(torch.tensor(w), torch.tensor(bg))
        return sum(n(x).softmax(1) for n in nets).argmax(1).numpy()


def report(title, y, p):
    print(f"\n{title}  ({len(y)} jolts)")
    print("  really \\ model said " + "".join(f"{c:>9}" for c in data.CLASSES) + "    right")
    for i, c in enumerate(data.CLASSES):
        if (y == i).any():
            row = [((y == i) & (p == j)).sum() for j in range(3)]
            print(f"  {c:<21}" + "".join(f"{n:>9}" for n in row) + f"{row[i] / sum(row):>9.0%}")


def export(nets, path):
    """Write the weights as C arrays. Batch-norm is folded into the convolutions."""
    parts = []
    for net in nets:
        nums = []
        for conv, norm in zip(net.conv, net.norm):
            k = norm.weight / torch.sqrt(norm.running_var + norm.eps)
            nums += [conv.weight * k[:, None, None], (conv.bias - norm.running_mean) * k + norm.bias]
        nums += [net.out.weight, net.out.bias]
        flat = torch.cat([n.detach().flatten() for n in nums]).tolist()
        lines = [",".join(f"{v:.4g}" for v in flat[i:i + 16]) for i in range(0, len(flat), 16)]
        parts.append("{" + ",\n".join(lines) + "}")
    text = (HERE / "pothole_model.h.template").read_text()
    text = text.replace("@NETS@", str(len(nets))).replace("@COUNT@", str(len(flat)))
    path.write_text(text.replace("@WEIGHTS@", ",\n".join(parts)))
    print(f"\nWrote {path}")


def main(rides):
    ex = data.Examples()
    data.add_svmz(ex)
    data.add_vermont(ex)
    data.add_india(ex)
    w, bg, y, src, group = ex.arrays()

    exam = np.isin(group, list(EXAM))
    print("Training for the exam ...")
    nets = train(w[~exam], bg[~exam], y[~exam], src[~exam])
    p = predict(nets, w[exam], bg[exam])
    for s in np.unique(src):
        m = src[exam] == s
        report(f"EXAM, vehicles and drives never trained on: {s}", y[exam][m], p[m])

    if rides:
        own = data.Examples()
        for r in rides:
            data.add_own_ride(own, r)
        ow, obg, oy, osrc, ogroup = own.arrays()
        report("YOUR RIDES, model trained on public data only", oy, predict(train(w, bg, y, src), ow, obg))
        if len(rides) >= 2:
            p = np.zeros(len(oy), dtype=int)
            for g in np.unique(ogroup):    # hide one ride, learn from the others, test on it
                m = ogroup == g
                nets = train(np.r_[w, ow[~m]], np.r_[bg, obg[~m]], np.r_[y, oy[~m]], np.r_[src, osrc[~m]])
                p[m] = predict(nets, ow[m], obg[m])
            report("YOUR RIDES, public data + your OTHER rides (show the jury this one)", oy, p)
        else:
            print("\nRecord at least 2 rides to test on a ride the model never saw.")
        w, bg, y, src = np.r_[w, ow], np.r_[bg, obg], np.r_[y, oy], np.r_[src, osrc]

    print("\nTraining the final model on everything ...")
    export(train(w, bg, y, src), HERE / "pothole_model.h")


if __name__ == "__main__":
    main(sys.argv[1:])
