# The box: wiring, first test, and what to do when something breaks

| Folder | Goes on |
|---|---|
| `roadsense_esp32/` | the main board (ESP32 DevKit V1) |
| `roadsense_camera/` | the camera board (ESP32-CAM) |
| `roadsense_recorder/` | the main board, only when recording rides to train the model |
| `tests/` | a pretend bus on a laptop, no hardware |

The code compiles with the real ESP32 compiler and was tried in an ESP32 emulator with pretend sensors. **It has not run on real parts yet.** Expect to fix something on the first day, most likely a wire.

## How the parts work together

1. 50 times a second the main board reads the motion sensor and the laser.
2. A jolt goes to the trained model: pothole, speed breaker or nothing.
3. The laser sits behind the wheel, so it passes the same spot a moment later. The code works out when from the speed, and looks at the laser around that moment. Road drops: pothole, with its depth. Road rises: speed breaker.
4. The place is worked out for the moment of the jolt, between two GPS fixes.
5. The main board tells the camera "57, 820 ms ago". The camera looks back in its film and saves `57.jpg`.
6. The line goes to the memory card first. When there is Wi-Fi, it goes to the website.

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
| Motion sensor (GY-521) | VCC, GND, SDA, SCL | 3V3, GND, GPIO21, GPIO22 |
| Laser (VL53L1X) | VIN, GND, SDA, SCL | 3V3, GND, GPIO21, GPIO22 (same two wires) |
| GPS (NEO-6M) | VCC, GND, **TX, RX** | 5V, GND, **GPIO16, GPIO17** |
| Memory card (HW-125) | VCC, GND, CS, SCK, MISO, MOSI | 5V, GND, GPIO5, GPIO18, GPIO19, GPIO23 |
| Green light | long leg through 220 Ω, short leg | GPIO26, GND |
| Camera (ESP32-CAM) | 5V, GND, **GPIO13** | 5V, GND, **GPIO27** of the main board |

Before anything is connected, turn the screw on the LM2596 until a multimeter shows **5.0 V**. It can come set to 12 V or more, which kills every part. All grounds must be joined. Never plug in USB while the 5 V from the converter is also connected.

Format both cards as **FAT32**. Mark one MAIN and one CAMERA.

## Setting up the Arduino IDE

1. Boards Manager: install **esp32 by Espressif**, newest 3.3.x.
2. Library Manager: **VL53L1X by Pololu** and **TinyGPSPlus by Mikal Hart**.
3. In `roadsense_esp32/`, copy `secrets.example.h`, call the copy `secrets.h`, fill it in. It never goes to GitHub.
4. In `config.h`, set `LASER_BEHIND_WHEEL_M` to the distance you measured.
5. Main board: choose *DOIT ESP32 DEVKIT V1*. Camera board: choose *AI Thinker ESP32-CAM*.
6. Want the photos on the website by themselves? Put a copy of the same `secrets.h` in `roadsense_camera/` too. Without it, the camera uses no Wi-Fi and the photos stay on its card.
7. To upload to the camera board, join GPIO0 to GND, press reset, upload, take the wire off, press reset. Pull the GPIO13 wire out while you do this.

## First test: one part at a time

Open the Serial Monitor at 115200. A `status` line comes every 10 seconds (or type `s`).

| Step | Connect | Good when |
|---|---|---|
| 1 | main board and light | light blinks 2 times, pause, 2 times |
| 2 | motion sensor | `level=1` after 2 s, `up=` close to 1.00, light now blinks 3 times |
| 3 | memory card | `ride=1`, light blinks 4 times |
| 4 | laser, 40 cm above the floor | `laser=` close to 400, `normal=` the same a few seconds later |
| 5 | GPS, **outside**, up to 5 minutes the first time | `sats=` 4 or more, `clock=1`, light steady |
| 6 | camera | its small red light stays on. `start.jpg` on its card is sharp and shows the ground |
| 7 | type `p` | a photo on the camera's card, a line starting with `E` in `rides/`, a dot on the website |

**Indoors or on the cart** there is no GPS. Set `TEST_WITHOUT_GPS` to `true` and `TEST_SPEED_KMH` to the real speed (time the cart over a measured distance). It then needs Wi-Fi once, to learn the time. Set it back to `false` before a real ride.

## What the lights say

| Green light on the box | Meaning |
|---|---|
| steady | logging |
| fast flicker | uploading |
| 1 blink | waiting for GPS |
| 2 blinks | motion sensor not answering |
| 3 blinks | memory card missing, loose or full |
| 4 blinks | laser not answering |
| 5 blinks | the box has shifted 3 times. Fix the mounting, then switch off and on |

| Red light on the camera board | Meaning |
|---|---|
| steady | ready |
| 2 / 3 / 4 blinks | camera / its memory card / main board silent |

## What can go wrong, and what the code does

| Problem | What happens |
|---|---|
| Laser dies, or sees sun, water or dirt | Bad readings are dropped. Potholes are still logged as "not sure", without depth. It tries the laser again every 5 s |
| Motion sensor wire comes loose | Noticed in 0.1 s. The code frees the stuck wires and restarts it every 2 s. No potholes meanwhile |
| Memory card pulled out or full | The newest 100 lines wait in memory and upload directly. It tries the card again every 20 s |
| Power cut | Each pothole is on the card at once. Next time a new file starts and photo numbers go on |
| No Wi-Fi all day | Everything waits on the card and is sent later, older rides too |
| Wi-Fi drops halfway | The batch is sent again. The database keeps one copy |
| One nonsense row | The website skips that row and keeps the rest |
| Website is slow or down | Tries less and less often. Never slows the sensors |
| GPS lost in an underpass | After 5 s without GPS nothing is logged, because nobody could find the pothole |
| Old GPS chip that thinks it is 2007 | The date is corrected |
| Box mounted crooked | At every start it finds which way is up |
| Box works loose | It measures "up" again. After 3 times it stops logging potholes and blinks 5 times |
| Doors, people walking, engine shaking | Ignored below 3 km/h, and small jolts on a flat road are ignored |
| Code freezes | The board restarts itself within 20 s |
| Garbled camera message | Has a checksum and is sent twice |
| A photo cannot be sent yet | It stays in `photos/` on the camera's card and goes later. Sent ones move to `sent/`. Nothing is deleted |
| The camera restarts when Wi-Fi is on (`Reason for starting: 9`) | The 5 V is too weak for camera and Wi-Fi together. Take `secrets.h` out of the camera folder, upload again, and load the photos from the card |
| Photo number already used | Saved as `57_2.jpg`, nothing is overwritten |
| `TEST_WITHOUT_GPS` left on | A real GPS fix above 15 km/h switches it off |

## What the code cannot fix

- **Speed.** At 40 km/h the bus moves about 45 cm between two photos and 22 cm between two laser readings. Small holes can be missed and photos blur. Demo at 5 to 20 km/h.
- **The laser sees one spot.** If the box is not in line with the wheel, jolt and laser look at different roads. Mount it straight behind a wheel.
- **Water.** A hole full of water can look flat to the laser.
- **The model** was trained on public data from other vehicles and calls many ordinary jolts potholes. That is why the laser or a second hit has to agree. Your own rides will improve it: see `ml/README.md`.
- **GPS** is right to about 3 to 5 m.

## Tests on a laptop

```bash
g++ -O2 -o /tmp/t firmware/tests/test_brain.cpp && /tmp/t
```

`log.h`, `imu.h` and `pothole_model.h` exist in more than one folder because the Arduino IDE only looks in the sketch's own folder. After changing one, copy it. `npm test` checks that they are the same.
