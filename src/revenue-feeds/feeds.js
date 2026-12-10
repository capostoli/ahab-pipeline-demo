// Stand-in for the revenue processors.
// In production, one processor for each ad partner loads the partner's report into a revenue summary table.
// A partner reports late, so a revenue row is visible only after revenueReportLagHours.

import { HOUR } from '../config.js';

export function loadRevenue({ warehouse, bus, config, revenue }) {
  const rows = revenue.map((row) => ({
    ...row,
    availableAt: row.ts + config.revenueReportLagHours * HOUR,
  }));
  warehouse.insert('revenue_summary', rows);
  bus.send('revenue-feeds', 'warehouse', 'revenue rows', rows.length);
  return rows.length;
}
