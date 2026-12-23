# Teaching RoadSense to tell potholes from speed breakers

The ESP32 feels a jolt. The model looks at 1.28 seconds of shaking around it and says **smooth**, **pothole** or **breaker**.

## Where it stands (23 Dec 2026)

Trained on public data and tested on vehicles the model had never seen:

| | Result |
| --- | --- |
| Potholes and breakers noticed as "something" | 90% (166 of 184) |
| Smooth clips wrongly flagged | 18% (10 of 56) |
| Real potholes named "pothole" | 49% (27 of 55) |
| All three classes right | 68% (always guessing "breaker" gets 54%) |

**Do not put it on the bus yet.** We also ran it on [phone recordings of Indian roads](https://github.com/VishalSingh25/Pothole-Project). On drives labelled "plain road" it still reported 25 to 38 potholes a minute. It needs examples from our sensor, on our vehicle, on our roads.

## Make it better: record your own rides

1. `pip install -r ml/requirements.txt`
2. Upload `firmware/roadsense_recorder/roadsense_recorder.ino`. Stick the sensor down hard and flat, z pointing up. Use the same spot every time.
3. A passenger (never the driver) runs `python ml/record.py ride1` on a laptop connected by USB.
4. After each pothole press `p` then Enter; after each speed breaker press `b` then Enter. Press within 3 seconds. `q` then Enter saves.
5. `python ml/train.py ml/recordings/*.csv` (in Windows Command Prompt, list the files by name).

Aim for 3 or more rides with about 50 potholes and 50 breakers in total. Those numbers are a rule of thumb. The last table train.py prints is the one to show the jury: it tests on rides the model did not train on.

`train.py` writes `pothole_model.h`. Call `classifyJolt(ax, ay, az)` with 64 samples taken 50 times a second, jolt in the middle. It is not connected to the main sketch yet; do that once the scores on your own rides are good. The main sketch must then use the recorder's sensor settings (50 readings a second, 21 Hz filter).

## The trap we found in the public data

The [public dataset](https://github.com/ricardo-carlos/SVMZ) (Carlos et al., IEEE T-ITS 2018) looks like 5,024 clips. Only 240 are different, and 239 of them are in both its training and its test files. Testing on those files is like an exam with the answers already seen. `train.py` keeps one copy of each clip and hides a whole vehicle for each test.

The dataset was recorded with phones in cars and pickups, and has no licence file. We download it and cite it; we do not copy it into this repo.
