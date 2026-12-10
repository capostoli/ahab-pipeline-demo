// Wires the stand-in projects together and runs one simulated story:
//   collect -> build -> train -> test -> score and send (with heals) -> verify
// The webpage and the tests both use this file.

import { DAY, HOUR, resolveConfig, formatTime } from './config.js';
import { createClock } from './lib/clock.js';
import { createBus } from './lib/bus.js';
import { createWarehouse } from './warehouse/warehouse.js';
import { createEventStream } from './event-stream/stream.js';
import { createLedger } from './ledger/ledger.js';
import { createArtifactStore } from './artifact-store/store.js';
import { createAdNetwork } from './ad-network/google.js';
import { createForwarder } from './forwarder/lambda.js';
import { createEventTracker } from './event-tracker/tracker.js';
import { loadRevenue } from './revenue-feeds/feeds.js';
import { createPopulation, CAMPAIGNS } from './mobile-app/population.js';
import { createUploader } from './arms/conversions/uploader.js';
import { createJobs } from './arms/jobs.js';

export const STAGE_IDS = Object.freeze(['collect', 'build', 'train', 'test', 'score', 'heal', 'verify']);

export function createPipeline(overrides = {}) {
  const config = resolveConfig(overrides);
  const clock = createClock(0);
  const bus = createBus();
  const warehouse = createWarehouse(clock);
  const stream = createEventStream();
  const ledger = createLedger(clock);
  const artifacts = createArtifactStore();
  const google = createAdNetwork({ clock, config });
  const forwarder = createForwarder({ google, bus });
  const tracker = createEventTracker({ warehouse, stream, bus, config });
  const uploader = createUploader({ warehouse, ledger, forwarder, tracker, bus, clock, config });
  const jobs = createJobs({ warehouse, artifacts, uploader, bus, clock, config });
  const results = {};

  const stages = {
    /** The apps, the tracker and the revenue feeds fill the raw tables. */
    collect() {
      bus.beginStage('collect');
      const population = createPopulation(config);
      warehouse.insert(
        'users',
        population.users.map((user) => ({ ...user, availableAt: user.installTs }))
      );
      for (const user of population.users) google.recordInstall(user.appInstanceId, user.campaignId);
      bus.send('google', 'mobile-app', 'installs from campaigns', population.users.length);
      bus.send('mobile-app', 'event-tracker', 'app events', population.events.length);
      const installDay = new Map(population.users.map((user) => [user.uuid, user.installDay]));
      const posted = tracker.post(population.events, (uuid) => installDay.get(uuid));
      const revenueRows = loadRevenue({ warehouse, bus, config, revenue: population.revenue });
      results.collect = {
        days: config.buildDay + 1,
        users: population.users.length,
        events: posted.accepted,
        rejectedEvents: posted.rejected,
        revenueRows,
        streamRecords: stream.recordCount(),
        byCampaign: CAMPAIGNS.map((campaign) => ({
          ...campaign,
          users: population.users.filter((user) => user.campaignId === campaign.id).length,
        })),
      };
      return results.collect;
    },

    /** The nightly sequence: build, then train, then test. A failure stops the sequence. */
    build() {
      clock.set(config.buildDay * DAY);
      bus.beginStage('build');
      results.build = { at: clock.now(), atText: formatTime(clock.now()), ...jobs.buildTrainingData() };
      return results.build;
    },
    train() {
      bus.beginStage('train');
      results.train = jobs.trainModel();
      return results.train;
    },
    test() {
      bus.beginStage('test');
      results.test = jobs.testModel();
      return results.test;
    },

    /** One day of live runs. A heal runs after some of them. */
    score() {
      const runs = [];
      const heals = [];
      config.scoreRunHoursUtc.forEach((hour, index) => {
        clock.set(config.buildDay * DAY + hour * HOUR);
        bus.beginStage('score');
        runs.push(jobs.scoreLiveUsers());
        if (config.healAfterRuns.includes(index + 1)) {
          clock.set(clock.now() + HOUR / 2);
          bus.beginStage('heal');
          heals.push(jobs.healConversions());
        }
      });
      results.score = { runs };
      results.heal = { runs: heals };
      return results.score;
    },

    /** Eight days later, every scored user has a complete seven-day value. */
    verify() {
      clock.set(config.verifyDay * DAY + 6 * HOUR);
      bus.beginStage('verify');
      results.verify = jobs.verify();
      const conversions = google.conversions();
      const ages = conversions.map((conversion) => (conversion.receivedAt - conversion.eventTimestamp) / HOUR);
      results.network = {
        report: google.report(),
        conversions: conversions.length,
        duplicates: google.duplicates().length,
        // Age of the event timestamp (the install hour) when the ad network received the event.
        newestEventHours: ages.length ? Math.min(...ages) : null,
        oldestEventHours: ages.length ? Math.max(...ages) : null,
      };
      return results.verify;
    },
  };

  return {
    config,
    stages,
    results,
    messages: () => Object.fromEntries(STAGE_IDS.map((id) => [id, bus.messagesFor(id)])),
    // Exposed for tests.
    services: { clock, bus, warehouse, stream, ledger, artifacts, google, forwarder, tracker, uploader, jobs },
  };
}

/**
 * Run the whole story. The nightly sequence stops at its first failure.
 * Scoring keeps its own schedule: it still runs, and it skips when nothing is promoted.
 */
export function runPipeline(overrides = {}) {
  const pipeline = createPipeline(overrides);
  const errors = {};
  pipeline.stages.collect();
  for (const id of ['build', 'train', 'test']) {
    try {
      const result = pipeline.stages[id]();
      if (id === 'build' && !result.ok) {
        errors.train = 'Skipped. The build did not pass its checks.';
        errors.test = errors.train;
        break;
      }
    } catch (error) {
      errors[id] = error.message;
      if (id === 'train') errors.test = 'Skipped. Training failed.';
      break;
    }
  }
  pipeline.stages.score();
  pipeline.stages.verify();
  return {
    config: pipeline.config,
    results: pipeline.results,
    errors,
    messages: pipeline.messages(),
  };
}
