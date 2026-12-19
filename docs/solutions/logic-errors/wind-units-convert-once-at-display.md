---
title: Wind map units are m/s, convert exactly once at display (583 km/h legend bug)
date: 2026-12-19
category: logic-errors
module: legend and probe
problem_type: logic_error
component: frontend
symptoms:
  - "Legend and tooltip showed 583 km/h where 162 km/h was expected"
root_cause: logic_error
resolution_type: code_fix
severity: high
tags: [units, wind, legend, open-meteo, om-files]
---

# Wind map units are m/s, convert exactly once at display

## Problem
Open-Meteo `.om` map files store wind in m/s, and palette stops are expressed in those base units. A legend and a tooltip converted the value to the display unit and then passed it to `formatNumber`, which converts again, so the top stop read 583 km/h instead of 162.

## Solution
Pass base-unit values to `formatNumber`; it converts internally. See `tickLabels` in `src/ui/legend.ts` and the probe in `src/ui/probe.ts`, which both call `formatNumber(value, kind, prefs)` with the raw value.

## Why This Works
There is one conversion point, at display. Stops and sampled values stay in base units everywhere else.

## Prevention
- `tests/unit/legend.test.ts` ("converts wind stops from m/s exactly once") pins 0, 10, 20, 30, 45 m/s to the km/h, knot and m/s labels. Keep it passing when touching legend or probe code.
- Never convert before calling `formatNumber`.
