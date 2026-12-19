---
title: Sailing UI safety rules for failed wind data, stale merges and DST day grouping
date: 2026-12-19
category: best-practices
module: sailing panels
problem_type: best_practice
component: frontend
severity: critical
applies_when:
  - "Summarising forecast days for a sailor"
  - "Merging responses from several API calls"
  - "Grouping an hourly series into local days"
tags: [safety, sailing, stale-data, timezone, dst]
---

# Sailing UI safety rules for failed wind data, stale merges and DST day grouping

## Context
A wrong calm message is a safety problem on the water. Three rules came out of today's work.

## Guidance
1. **Unknown is not calm.** When the wind request fails, the day summary says the wind is unknown. It never says "no force 7". See the verdict type and its `unknown` list in `src/panels/sailing.ts`.
2. **Merged responses stay honest about age.** A merge takes the oldest `fetchedAt` and the OR of the `stale` flags, so cached data shows the offline banner. Examples: `Math.min(sea.fetchedAt, ...)` and `sea.stale || ...` in `src/panels/marine.ts`, and the same pattern in `src/tools/route.ts`.
3. **Group days by IANA zone.** Use the place's IANA zone, not a single `utc_offset_seconds`, because a 16-day series can cross a daylight-saving change. See `dayKey` in `src/data/day.ts` and `tests/unit/day.test.ts` ("follows the daylight-saving change of an IANA zone").

## Why This Matters
Each failure is silent and plausible-looking: an empty wind column reads as no wind, a cached response reads as live, and a fixed offset shifts a day's hours by one after a DST change.

## When to Apply
Every new panel or tool that summarises forecasts or merges point-API responses.
