# Teaching RoadSense to tell potholes from speed breakers

The ESP32 feels a jolt that is bigger than this vehicle's usual shaking. Five small neural networks look at 1.28 seconds around it and vote: **smooth**, **pothole** or **breaker**.

## Where it stands (23 Dec 2026)

We compared 289 versions (neural networks and five simpler methods), then gave the chosen one an exam on vehicles and drives that were locked away the whole time. Run `python ml/train.py` to repeat it.

| Really was | Recorded in | Model was right |
| --- | --- | --- |
| Pothole | Mexico | 18 of 18 |
| Pothole | Vermont, USA | 71 of 86 (83%) |
| Speed breaker | Mexico | 17 of 38 (45%), most others were called potholes |
| Metal road studs | Mexico | 22 of 26 (85%) |
| Jolt on ordinary road | Vermont | 300 of 437 (69%) |
| Jolt on ordinary road | India | 77 of 82 (94%) |

Averaged fairly over the classes, the model we chose scored 77% on this exam and our first model 44%. Guessing gives 33%. The best simple method (an SVM) also scored 77%; we kept the neural networks because they were clearly ahead before the exam.

One more check, on [drives from Austin, USA](https://github.com/warstad11/pothole) that were never used for training: 10 of 12 real potholes found, 11 of 141 other bumps wrongly called potholes.

**It still needs your own rides before it goes on the bus:**

- When we hid a *whole dataset*, not just one vehicle, it did much worse. It found 26% to 53% of potholes, and called almost every jolt in the Indian drives a pothole or breaker. A new sensor on a new bus is exactly that situation.
- On the Indian drives labelled "potholes" it reports about as few potholes as on the plain ones. Nobody marked where those potholes are, so we cannot tell how many it misses.

## Make it better: record your own rides

1. `pip install -r ml/requirements.txt`
2. Upload `firmware/roadsense_recorder/roadsense_recorder.ino`. Stick the sensor down hard and flat, z pointing up. Use the same spot every time.
3. A passenger (never the driver) runs `python ml/record.py ride1` on a laptop connected by USB.
4. After each pothole press `p` then Enter; after each speed breaker press `b` then Enter. Press within 3 seconds. `q` then Enter saves.
5. `python ml/train.py ml/recordings/*.csv` (in Windows Command Prompt, list the files by name).

Aim for 3 or more rides with about 50 potholes and 50 breakers in total. Those numbers are a rule of thumb. The last table train.py prints is the one to show the jury: it tests on rides the model did not train on.

`train.py` writes `pothole_model.h`. The top of that file shows how to use it: call `road.push(ax, ay, az)` 50 times a second. It is not connected to the main sketch yet; do that once the scores on your own rides are good. The main sketch must then use the recorder's sensor settings (50 readings a second, 21 Hz filter).

## What we learned about public data

- **Repeated clips.** The [Mexican dataset](https://github.com/ricardo-carlos/SVMZ) looks like 5,024 clips. Only 240 are different, and 239 of them are in both its training and its test files. Testing on those files is like an exam with the answers already seen. We keep one copy of each.
- **Labels that do not match the shaking.** In [RoadSens-4M](https://doi.org/10.6084/m9.figshare.30341143) (Bangladesh), stretches marked pothole or bump for more than 6 seconds shake no more than the rest of the drive. We left it out.
- **Bigger is not always better.** We looked at about 20 public sources and train on three: Mexico, [Vermont](https://github.com/scramer27/road_surface_classification) and [India](https://github.com/VishalSingh25/Pothole-Project).

These three were recorded with phones and have no licence file. We download and credit them, and do not copy them into this repo. Ask the authors before using the model in a product.
