# Teaching RoadSense to tell potholes from speed breakers

The ESP32 feels a jolt that is bigger than this vehicle's usual shaking. Five small neural networks look at 1.28 seconds around it and vote: **smooth**, **pothole** or **breaker**.

## Where it stands (30 Dec 2026)

The model learned from **21 public datasets**, up from 3. Nine have labels we trust and teach it the answers. The other twelve are real drives without usable labels: the networks practise on them first by guessing hidden parts of each jolt (the "warm-up" in `train.py`).

The fairest test is to hide a *whole dataset*, train on the rest, and see how it does there. That is what a new sensor on a new bus will be like. Average over 12 groups of recordings from 10 datasets, each hidden in turn (we also used most of them to choose our settings, so expect a bit less on a new road):

| Really was | Old model (3 datasets) | New model |
| --- | --- | --- |
| Pothole, called a pothole | 40% | **55%** |
| Ordinary jolt, ignored | 57% | **69%** |
| Speed breaker, called a breaker | **51%** | 45% |
| Pothole or breaker, noticed as *something* | 82% | 81% |

So it finds more potholes with fewer false alarms, but mixes up breakers and potholes a little more. We let the pothole vote count double, because a missed pothole is worse than a wrong alarm.

The most useful set is [Pune](https://github.com/anvaysinkar/RoadSense): three Indian cars with the same parts as ours (ESP32, MPU6050, NEO-6M). With Pune hidden, the new model called 32 of 33 potholes potholes (old: 13), but only 2 of 18 breakers breakers (old: 6), and gave a wrong alarm on 78% of ordinary jolts (old: 72%). The model you flash has trained on Pune too.

**It still needs your own rides before it goes on the bus.** The false alarms above are the reason. Run `python ml/train.py` to repeat the training and the exam on locked-away vehicles.

## Make it better: record your own rides

1. `pip install -r ml/requirements.txt`
2. Upload `firmware/roadsense_recorder/roadsense_recorder.ino`. Stick the sensor down hard and flat, z pointing up. Use the same spot every time.
3. A passenger (never the driver) runs `python ml/record.py ride1` on a laptop connected by USB.
4. After each pothole press `p` then Enter; after each speed breaker press `b` then Enter. Press within 3 seconds. `q` then Enter saves.
5. `python ml/train.py ml/recordings/*.csv` (in Windows Command Prompt, list the files by name).

Aim for 3 or more rides with about 50 potholes and 50 breakers in total. Those numbers are a rule of thumb. The last table train.py prints is the one to show the jury: it tests on rides the model did not train on.

`train.py` writes `pothole_model.h`. The top of that file shows how to use it: call `road.push(ax, ay, az)` 50 times a second. It also writes the copy that `firmware/roadsense_esp32/` uses. There the laser has to agree before a pothole counts as sure, because the model alone gives many false alarms. Judge it on your own rides.

## The datasets

We opened about 60. These 21 are in the model. The list with exact versions is in `more_sources.py` (and `roadsense_data.py` for the first three).

| Dataset | Where, vehicle | Used for | Licence |
| --- | --- | --- | --- |
| [SVMZ](https://github.com/ricardo-carlos/SVMZ) | Mexico, 5 vehicles, plus metal studs | potholes, breakers | none given |
| [Vermont](https://github.com/scramer27/road_surface_classification) | USA, car | potholes, breakers | none given |
| [Pothole-Project](https://github.com/VishalSingh25/Pothole-Project) | India | plain road | none given |
| [Pune RoadSense](https://github.com/anvaysinkar/RoadSense) | India, 3 cars, our hardware | potholes, breakers | none given |
| [Delhi](https://github.com/rayidali/Speed-Breaker-Prediction) | India, car | breakers | none given |
| [Indonesia](https://github.com/s-budidarma/dataset-smarphone-sensor-for-road-surface-monitoring) | cars and motorcycles | potholes, breakers | none given |
| [Two-wheeler](https://github.com/Harshit-Soni78/Two-Wheeler-Road-Surface-Classifier) | India, scooters | plain road, breakers | none given |
| [TranSET](https://zenodo.org/records/3473175) | Louisiana, car | potholes, breakers | CC BY 4.0 |
| [JRC Ispra](https://zenodo.org/records/4046765) | Italy, 12 vehicles | breakers | CC BY 4.0 |
| [ScootSense](https://github.com/indra-2007/Real-World-Road-Roughness-Pothole-Mapping-IMU-Edge-Vision-Bengaluru-) | Bengaluru, scooter | warm-up | none given |
| [RoadSens-4M](https://doi.org/10.6084/m9.figshare.30341143) | Bangladesh | warm-up | see its page |
| [Massachusetts](https://zenodo.org/records/4386256) | USA, 2 phones, 7 hours | warm-up | CC0 |
| [Hangzhou](https://github.com/chch-chips/accel-svm-pipeline) | China | warm-up | none given |
| [Two sensors](https://github.com/Vijayaragavan185/Road_Pothole_Detection_And_Reporting_System) | MPU on both sides | warm-up | none given |
| [Egypt](https://github.com/haninnader/road-surface-quality-ml) | 4 phones | warm-up | none given |
| [Driving Events](https://zenodo.org/records/6570972) | Brazil, VW Fox | warm-up | CC BY 4.0 |
| [BYD Atto](https://www.kaggle.com/datasets/dinupadevinda/byd-atto-bmi160-imu-driving-events) | Sri Lanka, car | warm-up | CC BY |
| [Eindhoven](https://github.com/thesuacar/road-checker) | Netherlands, bicycle | warm-up | none given |
| [Driving-Profile](https://github.com/vaibhav9518/Driving-Profile) | one drive | warm-up | none given |
| [Speed breaker phone](https://www.kaggle.com/datasets/rudhirmahalik/accelerometer-reading-for-speed-breaker) | phone | warm-up | MIT |
| [pothole_MATLAB](https://github.com/aswathselvam/pothole_MATLAB) | one 4-minute drive | warm-up | none given |

We download these and credit them, and do not copy them into this repo. "None given" means nobody said you may use it: fine to learn from, but ask the authors before using the model in a product.

**Kept out of training because their licence forbids commercial use:** [PVS](https://www.kaggle.com/datasets/jefmenegazzo/pvs-passive-vehicular-sensors-datasets) (Brazil), [Uberlandia motorcycle](https://www.kaggle.com/datasets/lukimaxxx/dataset-artigo2a), [Luneburg bicycles](https://www.kaggle.com/datasets/nilshmeier/bike-underground-detection) and [Austin](https://github.com/warstad11/pothole). We only test on some of them.

**Why the others failed:** copies of another set, computer-made data, photos only, ready-made statistics instead of raw readings, or fewer than about 20 readings a second (too slow to see a pothole).

## What we learned about public data

- **Repeated clips.** SVMZ looks like 5,024 clips. Only 240 are different, and 239 of them are in both its training and its test files. Testing on those files is like an exam with the answers already seen. We keep one copy of each.
- **Labels that do not match the shaking.** In RoadSens-4M, stretches marked pothole or bump for more than 6 seconds shake no more than the rest of the drive. Using its labels made the model worse, so it is only in the warm-up.
- **Codes without a key.** The Indonesian labels are just numbers. We worked out what they mean from the shaking and from our older model, so they are our best reading, not the authors' word.
- **Bigger is not always better.** Adding Bengaluru scooter rides as "smooth road" made it worse, because those roads do have potholes.
