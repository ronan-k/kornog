---
title: Load the 0.25 degree global grid before the finer grid
date: 2026-12-19
category: performance-issues
module: model catalogue
problem_type: performance_issue
component: frontend
symptoms:
  - "Global map field takes over a minute to appear in the browser"
root_cause: config_error
resolution_type: config_change
severity: medium
tags: [open-meteo, ecmwf, gfs, domains, om-files]
---

# Load the 0.25 degree global grid before the finer grid

## Problem
The map layer loads a whole global field at once. The finer global grids take over a minute in a browser.

## Solution
Order each model's `domains` list so the 0.25 degree domain comes first: `ecmwf_ifs025` before `ecmwf_ifs`, and `ncep_gfs025` before `ncep_gfs013`. GFS is split across the two domains (surface fields on `ncep_gfs013`, upper air on `ncep_gfs025`), and a variable is read from the first domain that provides it. See `MODELS` and the `domains` doc comment in `src/data/catalogue.ts`.

## Why This Works
The lighter grid answers first, so the user sees a field quickly. The finer domain stays available as a later fallback.

## Prevention
- When adding a global model, put its lightest global grid first in `domains`.
- Time-to-first-field on a global model is a manual check, no automated test covers it.
