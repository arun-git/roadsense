# The box: wiring, first test, and what to do when something breaks

| Folder | Goes on |
|---|---|
| `roadsense_esp32/` | the main board (ESP32 DevKit V1) |
| `roadsense_camera/` | not used: we have no camera board |
| `roadsense_recorder/` | the main board, only when recording rides to train the model |
| `tests/` | a pretend bus on a laptop, no hardware |

The code compiles with the real ESP32 compiler and was tried in an ESP32 emulator with pretend sensors. **It has not run on real parts yet, and not on real Wi-Fi.** Expect to fix something on the first day, most likely a wire.

## The small cart (how it is set now)

`SMALL_CART` in `config.h` is `true`: the box (21 x 15 x 6 cm) stands on little wheels and is pushed over a track. The rules are in `cart.h`. The laser decides: track further away = pothole, closer = speed bump. A jolt at the same moment makes it "sure". The trained model is not used, because it only knows real vehicles.

| What | Size |
|---|---|
| Smallest hole or bump that counts | Build 2 cm. 1.5 cm is usually found. At 1 cm (`CART_MIN_MM`, the limit) it is missed about half the time or more |
| Pothole | about 2 cm deep, 8 to 12 cm long, wide enough to lie under the wheels and the laser |
| Speed bump | about 2 cm high, 5 to 8 cm long, over the whole width |
| Flat track | 50 cm before the pothole, 60 cm between pothole and bump, 50 cm at the end |
| Laser to track | 6 to 8 cm is best, up to 10 cm works. Under 4 cm the laser is not reliable, and a bump brings it closer |
| Speed | 1 metre in 3 to 5 seconds. At most 1 metre in 2 seconds |

Put the cart on flat track and keep it still for 3 seconds after switching on, until `normal` in the status shows a distance. If it is pushed back over the pothole, that counts as a second hit. On the website all hits are at one place, because there is no GPS indoors.

On a real vehicle set `SMALL_CART` and `TEST_WITHOUT_GPS` to `false`. The rest of this page is about that, where the two differ.

## How the parts work together

1. 50 times a second the main board reads the motion sensor and the laser.
2. A jolt goes to the trained model: pothole, speed breaker or nothing.
3. The laser sits behind the wheel, so it passes the same spot a moment later. The code works out when from the speed, and looks at the laser around that moment. Road drops: pothole, with its depth. Road rises: speed breaker.
4. The place is worked out for the moment of the jolt, between two GPS fixes.
5. With a hotspot, the line goes to the website within a few seconds. Without one, it is kept in the ESP32's own memory, survives switching off, and is sent when the hotspot is back.

There is no camera and no memory card. Take photos with a phone and add them on the pothole dashboard with **Add a photo**.

| Jolt says | Laser says | Saved as |
|---|---|---|
| pothole or breaker | drop of 4 cm or more | pothole, **sure**, with depth |
| pothole or breaker | rise of 4 cm or more | speed breaker |
| pothole | flat, or no laser | pothole, not sure (the map waits for a second hit) |
| breaker | flat, or no laser | speed breaker, not sure |
| nothing | drop, several readings in a row | pothole, not sure (the wheel missed it) |
| small jolt | flat | nothing |

## Wiring

| Part | Pin | Goes to |
|---|---|---|
| Motion sensor (MPU6500; an MPU6050 works too) | VCC, GND, SDA, SCL | 3V3, GND, GPIO21, GPIO22 |
| Laser (VL53L0X) | VIN, GND, SDA, SCL | 3V3, GND, GPIO21, GPIO22 (same two wires) |
| GPS (NEO-6M) | VCC, GND, **TX, RX** | 5V, GND, **GPIO16, GPIO17** |
| Green light | long leg through 220 Ω, short leg | GPIO26, GND |
| Battery holder (2 x 18650, in series) | +, - | LM2596 IN+, IN- |
| LM2596 | OUT+, OUT- | VIN (the 5V pin), GND |

Before anything is connected, turn the screw on the LM2596 until a multimeter shows **5.0 V**. It can come set to 12 V or more, which kills every part. All grounds must be joined. Never plug in USB while the 5 V from the converter is also connected.

GPIO5, 18, 19, 23 and 27 stay empty. There is no fuse, so let a mentor check the battery wires first.

## Setting up the Arduino IDE

1. Boards Manager: install **esp32 by Espressif**, version 3.3.13 (tested). 4.0.0 compiles too, with little space left.
2. Library Manager: **VL53L0X by Pololu** and **TinyGPSPlus by Mikal Hart**.
3. In `roadsense_esp32/`, open `secrets.h` (if it is not there, copy `secrets.example.h` and call the copy `secrets.h`). Fill in the hotspot name and password. It never goes to GitHub.
4. Set `SERVER_URL` to `http://` + your laptop's number + `:3000/api/ingest`. On a Mac, join the laptop to the same hotspot and type `ipconfig getifaddr en0` in Terminal to see the number. It can change, so check it again on the day.
5. On a real vehicle only: in `config.h`, set `LASER_BEHIND_WHEEL_M` to the distance you measured.
6. Board: *DOIT ESP32 DEVKIT V1*. Unplug the battery, plug in USB, press Upload. If it says "Connecting..." for long, hold the BOOT button.

The hotspot must be **2.4 GHz**. On an iPhone switch on *Maximise Compatibility*, on Android choose the 2.4 GHz band.

**A website with https** (Vercel) makes the program too big for that board choice. Choose *ESP32 Dev Module* instead, with Partition Scheme *No OTA (2MB APP/2MB SPIFFS)*. Changing this clears what was stored.

## First test: one part at a time

Open the Serial Monitor at 115200. A status block comes every 10 seconds (or type `s`), with one value on each line. Type `m` for more values, such as `sats` and `store`.

| Step | Connect | Good when |
|---|---|---|
| 1 | main board and light | light blinks 2 times, pause, 2 times |
| 2 | motion sensor | `sensor=MPU6500`, `level=1` after 2 s, `up=` close to 1.00, light now blinks 4 times |
| 3 | laser, 40 cm above the floor | `laser=` close to 400, `normal=` the same a few seconds later, light blinks once |
| 4 | GPS, **outside**, up to 5 minutes the first time | `sats=` 4 or more, `clock=1` |
| 5 | hotspot on, website running on the laptop | `N,wifi connected`, then `online=1` and `http=200` once it has a place, light steady |
| 6 | type `p` | a line starting with `E`, and a dot on the website |
| 7 | switch the hotspot off, type `p`, wait, switch it on | `stored_kb` or `waiting` goes up, then back to 0, and the dot appears |

The very first start prints red `littlefs` errors ("Corrupted", "mount failed"). That is normal: the memory is empty and is being prepared. `store=1` means it worked.

**Indoors or on the cart** there is no GPS, so `TEST_WITHOUT_GPS` is `true`. It then needs Wi-Fi with internet once, to learn the time. Wait for `clock=1`. Set it back to `false` before a real ride.

## What the lights say

| Green light on the box | Meaning |
|---|---|
| steady | logging |
| fast flicker | uploading |
| 1 blink | waiting for GPS |
| 2 blinks | motion sensor not answering |
| 3 blinks | no hotspot, or the website does not answer. **Still logging**, kept inside the ESP32 |
| 4 blinks | laser not answering |
| 5 blinks | the box has shifted 3 times. Fix the mounting, then switch off and on |

## What can go wrong, and what the code does

| Problem | What happens |
|---|---|
| Laser dies, or sees sun, water or dirt | Bad readings are dropped. Potholes are still logged as "not sure", without depth. It tries the laser again every 5 s |
| Motion sensor wire comes loose | Noticed in 0.1 s. The code frees the stuck wires and restarts it every 2 s. No potholes meanwhile |
| No hotspot all day | Everything is kept inside the ESP32, for many hours, and sent later. When full, the oldest lines go first |
| Power cut | Without a hotspot each pothole is stored at once, and the other lines about every 80 s. With a hotspot at most the last few seconds are lost |
| Hotspot drops halfway | The batch is sent again. The website keeps one copy |
| `http=-1` | The laptop was not found: wrong number in `SERVER_URL`, laptop on other Wi-Fi, website not running, or the Mac's firewall is blocking it |
| `http=401` | `DEVICE_KEY` is not the same as on the website |
| No hotspot at all | Type `d` in the Serial Monitor: it prints every stored line. Copy them into a `.csv` file and load it on the dashboard |
| One nonsense row | The website skips that row and keeps the rest |
| Website is slow or down | Tries less and less often, at least once a minute. Never slows the sensors |
| Storing inside the ESP32 | Stops the sensors for about 1/20 s. It is done many lines at a time, and only without a hotspot |
| GPS lost in an underpass | After 5 s without GPS nothing is logged, because nobody could find the pothole |
| Old GPS chip that thinks it is 2007 | The date is corrected |
| Box mounted crooked | At every start it finds which way is up |
| Box works loose | It measures "up" again. After 3 times it stops logging potholes and blinks 5 times |
| Doors, people walking, engine shaking | Ignored below 3 km/h, and small jolts on a flat road are ignored |
| Code freezes | The board restarts itself within 20 s |
| `TEST_WITHOUT_GPS` left on | A real GPS fix above 15 km/h switches it off |

## What the code cannot fix

- **Speed.** At 40 km/h the bus moves about 22 cm between two laser readings. Small holes can be missed. Demo at 5 to 20 km/h.
- **The laser sees one spot.** If the box is not in line with the wheel, jolt and laser look at different roads. Mount it straight behind a wheel.
- **Water.** A hole full of water can look flat to the laser.
- **The model** was trained on public data from other vehicles and calls many ordinary jolts potholes. That is why the laser or a second hit has to agree. Your own rides will improve it: see `ml/README.md`.
- **GPS** is right to about 3 to 5 m.

## Tests on a laptop

```bash
g++ -O2 -o /tmp/t firmware/tests/test_brain.cpp && /tmp/t                  # real vehicle
g++ -O2 -std=c++17 -o /tmp/c firmware/tests/test_cart.cpp && /tmp/c        # small cart
```

`log.h`, `imu.h` and `pothole_model.h` exist in more than one folder because the Arduino IDE only looks in the sketch's own folder. After changing one, copy it. `npm test` checks that they are the same.
