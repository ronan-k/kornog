---
title: Weather field does not appear until a mouse move in unfocused or headless windows
date: 2026-12-19
category: ui-bugs
module: map layers
problem_type: ui_bug
component: frontend
symptoms:
  - "The weather field stays invisible after setUrl until the user moves the mouse"
  - "Headless screenshots show a bare basemap"
root_cause: async_timing
resolution_type: code_fix
severity: medium
tags: [maplibre, weather-map-layer, repaint, headless, playwright]
---

# Weather field does not appear until a mouse move in unfocused or headless windows

## Problem
After a layer URL is set, the field is uploaded to the GPU but the map does not draw again, so nothing shows in an unfocused window or a headless browser.

## Symptoms
- The field appears only after a mouse move over the map.
- Headless screenshots taken right after load show no field.

## What Didn't Work
- Waiting longer before the screenshot: with no repaint request the map stays idle however long you wait.

## Solution
Per this session's finding, `@openmeteo/weather-map-layer` 0.3.4 calls `map.triggerRepaint()` only while `document.hasFocus()` (not re-read from the library source in this run). After `setUrl`, run a short `requestAnimationFrame` loop that calls `triggerRepaint` for a bounded time. Keep a single chain, extend its deadline on later calls, and cancel it on clear and remove. See `nudge()` and `stopNudge()` in `src/layers/weather-layer.ts`.

For headless screenshots, call `page.mouse.move` before capturing.

## Why This Works
The library's own repaint requests are gated on window focus. The loop supplies the repaints the cross-fade needs regardless of focus.

## Prevention
- Never rely on the library to schedule repaints in tests or screenshot scripts.
- Keep exactly one rAF chain, otherwise chains pile up on rapid layer switches.
