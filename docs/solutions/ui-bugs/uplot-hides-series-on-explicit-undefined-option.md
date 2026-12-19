---
title: uPlot hides a series when an option is an explicit undefined
date: 2026-12-19
category: ui-bugs
module: charts
problem_type: ui_bug
component: frontend
symptoms:
  - "A chart series is missing although its data is present"
root_cause: wrong_api
resolution_type: code_fix
severity: medium
tags: [uplot, charts, options, undefined]
---

# uPlot hides a series when an option is an explicit undefined

## Problem
uPlot merges options over its defaults. Passing a key such as `show: undefined` overrides the default `show: true` and hides the series.

## Solution
Spread optional options instead of assigning keys that may be undefined, or drop undefined keys before handing the object to uPlot. `src/panels/charts.ts` has a helper that filters undefined entries, documented in its comment.

## Why This Works
An absent key keeps uPlot's default, an explicit undefined replaces it.

## Prevention
- Write `{ ...base, ...(x === undefined ? {} : { show: x }) }`, not `{ show: x }`.
- Route every uPlot option object through the helper.
