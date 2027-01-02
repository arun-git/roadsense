"""Record a labelled ride from the ESP32 (running roadsense_recorder) over USB.

    python ml/record.py ride1            finds the USB port by itself
    python ml/record.py ride1 COM5       or name the port

Right after the vehicle goes over something, type a letter and press Enter:
    p = pothole     b = speed breaker     q = stop and save
Press within 3 seconds. Leave ordinary road unmarked: it becomes the "smooth" examples.
"""
import csv
import sys
import threading
from pathlib import Path

import serial
from serial.tools import list_ports

KEYS = {"p": "pothole", "b": "breaker"}
pressed = []


def listen():
    while True:
        key = input().strip().lower()
        pressed.append(key)
        if key == "q":
            return


def main():
    name = sys.argv[1]
    ports = [p.device for p in list_ports.comports() if p.vid]  # USB devices only
    if len(sys.argv) > 2:
        port = sys.argv[2]
    elif len(ports) == 1:
        port = ports[0]
    else:
        sys.exit(f"Name the port, for example: python ml/record.py {name} COM5\nUSB ports found: {ports}")
    out = Path(__file__).parent / "recordings" / f"{name}.csv"
    out.parent.mkdir(exist_ok=True)
    if out.exists():
        sys.exit(f"{out} already exists. Pick a new name.")

    print(__doc__)
    threading.Thread(target=listen, daemon=True).start()
    n = marks = 0
    with serial.Serial(port, 115200, timeout=2) as esp, open(out, "w", newline="") as f:
        esp.readline()  # the first line is often cut in half
        w = csv.writer(f)
        w.writerow(["ax", "ay", "az", "label"])
        while True:
            line = esp.readline().decode(errors="ignore").strip()
            try:
                ax, ay, az = map(float, line.split(","))
            except ValueError:
                print("ESP32 says:", line or "nothing (is the recorder sketch running?)")
                ax = None
            if "q" in pressed:
                break
            if ax is None:
                continue
            key = pressed.pop(0) if pressed else ""
            label = KEYS.get(key, "")
            w.writerow([ax, ay, az, label])
            n += 1
            if label:
                marks += 1
                print(f"  marked {label} ({marks} so far)")
    print(f"Saved {out}: {n / 50 / 60:.1f} minutes, {marks} marks")


if __name__ == "__main__":
    main()
