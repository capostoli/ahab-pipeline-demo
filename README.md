# Ahab pipeline demo

Ahab is a machine learning pipeline for mobile app campaigns. It reads the first four hours of a new app user, predicts what that user will earn in seven days, and tells the ad network about five hours after the install. A campaign that bids on value can then learn in hours.

This repository is a public demo of that pipeline. The page is an animated walkthrough of the system map. It shows how the pipeline worked and how its projects talked to each other. It runs in a browser on synthetic data.

**Live page:** https://capostoli.github.io/ahab-pipeline-demo/

> **No real data.** Every user, event and dollar in this repository is invented from a random seed. The repository has no production code, no production data, no credentials and no customer or user information. The page collects nothing and makes no request to another site.

## What the page shows

The page is one screen: **the system, one stage at a time**. A map of the twelve projects is the stage, and a walkthrough plays on it.

- **Scenes.** The walkthrough has nine scenes: an overview of the whole loop, then the eight stages of one run (collect, build, train, test, score and send, heal, verify, report).
- **Beats.** Each scene plays the messages of that stage in the order of the run. In one beat, a token moves along the connection from the sender to the receiver, the two systems light up, and the job inside the job host lights up. A caption says what was sent, with the numbers of the current run.
- **Breakdown of each system.** While a system acts in a beat, a panel beside the map shows what it is, its technology in production, what it takes in, what it gives out, and the folder that stands in for it here. Each of the twelve systems gets its breakdown one time or more. Select a system on the map to pause and read its breakdown.
- **One run.** The page plays the run of seed 1841, a normal night: the gate promotes the model.
- **Controls.** Play and pause, previous and next beat, a jump to each scene, restart, and a progress bar on each scene. Keyboard: space plays or pauses, the left and right arrow keys go one beat back or forward.
- **Less motion.** If your system asks for reduced motion, the walkthrough does not start by itself and no token moves. Each beat is a static highlight, and you step with the controls.

Two address parameters change the run:

- `?seed=13` plays a night when the gate holds the model. The test scene shows the gate, live scoring skips, and the heal still sends. Each seed gives a different run.
- `?speed=2` plays two times as fast (from 0.25 to 16).

## How the projects connect

```mermaid
flowchart LR
  ads[Ad network] -- installs --> app[Mobile apps]
  app -- events --> tracker[Event Tracker]
  tracker -- events and upload pings --> wh[(Data warehouse)]
  tracker -- batched copy --> stream[Event stream]
  rev[Revenue processors] -- revenue rows --> wh
  wh -- rows --> arms[ARMS job host]
  arms -- training and live tables --> wh
  arms -- bundles and pointers --> store[(Artifact store)]
  store -- promoted bundle --> arms
  arms -- user reservations --> ledger[(Delivery ledger)]
  arms -- conversion events --> fwd[Forwarder]
  fwd -- conversion events --> ads
  arms -- upload pings --> tracker
  stream --> arms
  wh -- tables --> reports[Reports web app]
  reports -- pages --> update[Weekly UA update]
  ads -- campaign reports --> update
```

## One run, stage by stage

| Stage | When | What happens |
| --- | --- | --- |
| 1. Collect | All day | The apps post events to the Event Tracker. The tracker writes them to the warehouse and copies them to the event stream. Revenue processors load partner reports. |
| 2. Build | Nightly | The job host builds the training table: features from the first four hours, a label from the first seven days. Then it runs its checks. A failed check blocks training. |
| 3. Train | After the build | The model code fits on the train block and tunes on the dev block. The bundle goes to the artifact store. Then the `latest-model` pointer is written. |
| 4. Test | After training | The test block is scored one time. A gate reads Over, Missed and told / earned. Only a model that passes gets the `promoted-model` pointer. |
| 5. Score and send | Every 4 hours | The job host builds the live cohort (installs 5 to 24 hours old), scores it with the promoted model, and uploads a predicted value for each selected user. |
| 6. Heal | Every 8 hours | Users that the model did not send, but who already earned more than a minimum, are sent with their real revenue. |
| 7. Verify | Daily | After day seven, the job compares what was told with what was earned. |
| 8. Report | Weekly | People read the results in the reports web app and in a weekly update. This stage is not simulated. |

## Eight rules that kept it honest

1. **Cut every feature at the four-hour wall.** No feature reads an event at or after hour four. No label column is an input.
2. **Split users by install date, not at random.** A random split lets the model see next week through this week's neighbours.
3. **Keep two pointers: latest and promoted.** Scoring reads the promoted pointer only. It never falls back to the latest model.
4. **Put a gate before every promotion.** A missing number fails. A model that misses the gate is kept and never used.
5. **Drop a low prediction. Do not raise it to the floor.** A dropped user is not consumed, so a later run can offer the user again.
6. **One user, one send.** A ledger reservation protects immediately. An upload ping in the warehouse protects for the long term.
7. **Stamp each event with the install hour.** The stamp is stable between runs and inside the freshness limit of the ad network.
8. **Price in mean dollars, not log dollars.** A model fitted on log dollars predicts the typical user, and the price comes out low.

## Run it

You need Node.js 20 or later. The project has no dependencies to install.

```bash
npm start        # serves the page at http://localhost:8123
npm test         # runs the test suite
npm run run:cli  # runs the pipeline in the terminal and prints the main numbers
```

The page uses JavaScript modules, so open it through the local server and not as a file.

```bash
node tools/run-cli.js 13     # seed 13: the promotion gate holds the model
node tools/sweep.js 1 20     # 20 seeds: the numbers that the gate reads
```

## Repository layout

Each folder in `src/` stands in for one real project.

| Folder | Stands in for | What it does here |
| --- | --- | --- |
| `src/mobile-app` | The mobile apps and their users | Invents users, first-day events and eight days of revenue |
| `src/event-tracker` | The event ingestion API | Validates events, writes them to the warehouse, batches a copy to the stream, accepts upload pings |
| `src/event-stream` | The event stream | Holds batched records. A reader with a checkpoint resumes where it stopped |
| `src/revenue-feeds` | The revenue processors | Loads revenue rows with a reporting delay |
| `src/warehouse` | The data warehouse | In-memory tables with a time gate: a row that becomes available in the future is not returned |
| `src/arms` | The job host | One function for each job. `sql/` holds the build steps, with the PART numbers of the original runbook |
| `src/arms/conversions` | The conversion uploader | Gates, the ledger reservation, the upload, the ping |
| `src/ml` | The model code | Fit, operating point, scorecard, scoring |
| `src/artifact-store` | The object store | Model bundles and the two pointers |
| `src/ledger` | The delivery ledger | A key-value store with three single-key commands |
| `src/forwarder` | The forwarding function | Forwards a request to the ad network and returns the reply unchanged |
| `src/ad-network` | The ad network | Accepts or refuses conversions and counts duplicates |
| `src/pipeline.js` | (none) | Wires the stand-ins together and runs one story |
| `web/` | (none) | The page: the system map (`system-map.js`), the script of scenes and beats (`walkthrough.js`), and the player (`app.js`) |
| `tests/` | (none) | Tests for each rule above |

## What the demo makes simpler

- The models are small linear models. Production used gradient-boosted trees.
- One product. Production had a model, a set of tables and an event for each product.
- Thirteen features from four event sources. Production had about forty features from thirteen sources.
- Seven-day value is the first 8 x 24 hours after the install. Production used calendar days 0 to 7.
- Everything is in memory. Production scanned tens of terabytes, so each extraction had hard date bounds.
- The gate limits, the floors and the windows are demo values, tuned for the synthetic data. See `src/config.js`.
- The same seed gives the same run. Weights are stored with nine decimals so that two JavaScript engines agree.

## Tests

`npm test` runs 71 tests. They cover the stores, the feature wall, the event order, the models, the operating point, the gate, every gate of the uploader, the two failure cases of the forwarder, the whole pipeline, and the script of the walkthrough.

Some tests to read first:

- `tests/features.test.js`: a feature reads the last second before the wall and nothing at the wall.
- `tests/uploader.test.js`: a second run in the same hour sends nobody. A timeout leaves the users reserved.
- `tests/pipeline.test.js`: a model that the gate holds is never used.
- `tests/walkthrough.test.js`: every message of a run is one beat, and each of the twelve systems gets its breakdown.
