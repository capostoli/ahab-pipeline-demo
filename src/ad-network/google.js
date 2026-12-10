// Stand-in for the ad network (its conversion ingestion API and its record of installs).
// It knows which campaign drove each install, so it can credit a conversion to a campaign.
// Ingestion is additive: the network does not remove a duplicate. The sender must prevent one.

import { HOUR } from '../config.js';

export function createAdNetwork({ clock, config }) {
  const installs = new Map(); // appInstanceId -> campaignId
  const conversions = [];

  return {
    /** The network sees each install that its campaigns drove. */
    recordInstall(appInstanceId, campaignId) {
      if (appInstanceId) installs.set(appInstanceId, campaignId);
    },

    /** One request is accepted or refused as a whole. */
    ingest({ destination, validateOnly = false, events }) {
      const now = clock.now();
      for (const event of events) {
        if (!installs.has(event.appInstanceId)) {
          return { statusCode: 400, error: `Unknown app instance ${event.appInstanceId}.` };
        }
        if (!(event.value > 0)) {
          return { statusCode: 400, error: 'A conversion value must be more than zero.' };
        }
        if (now - event.eventTimestamp > config.googleFreshnessHours * HOUR) {
          return { statusCode: 400, error: `An event timestamp is more than ${config.googleFreshnessHours} hours old.` };
        }
      }
      if (!validateOnly) {
        for (const event of events) {
          conversions.push({ ...event, destination, campaignId: installs.get(event.appInstanceId), receivedAt: now });
        }
      }
      return { statusCode: 200, ingested: validateOnly ? 0 : events.length };
    },

    /** What the bidder can see: conversions and value, by campaign. */
    report() {
      const byCampaign = new Map();
      for (const conversion of conversions) {
        const row = byCampaign.get(conversion.campaignId) ?? { campaignId: conversion.campaignId, conversions: 0, value: 0 };
        row.conversions += 1;
        row.value += conversion.value;
        byCampaign.set(conversion.campaignId, row);
      }
      return [...byCampaign.values()].sort((a, b) => a.campaignId.localeCompare(b.campaignId));
    },

    conversions: () => conversions.map((conversion) => ({ ...conversion })),

    /** App instances that got more than one conversion of the same event. Must stay empty. */
    duplicates() {
      const seen = new Map();
      for (const conversion of conversions) {
        const key = `${conversion.eventName}|${conversion.appInstanceId}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
      return [...seen.entries()].filter(([, count]) => count > 1).map(([key]) => key);
    },
  };
}
