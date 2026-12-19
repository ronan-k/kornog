---
title: MapLibre worker missing in the Vite production bundle gives a bare map
date: 2026-12-19
category: build-errors
module: map
problem_type: build_error
component: tooling
symptoms:
  - "The built site shows a bare map with no basemap or layers while dev works"
root_cause: config_error
resolution_type: code_fix
severity: high
tags: [maplibre, vite, worker, bundling, e2e]
---

# MapLibre worker missing in the Vite production bundle gives a bare map

## Problem
MapLibre 6 resolves its worker relative to its own module. After bundling that module no longer exists, so the production site renders a bare map while `vite dev` works.

## Solution
Ship the worker as an asset and point MapLibre at it, before creating any map:

```ts
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
maplibregl.setWorkerUrl(maplibreWorkerUrl);
```

This is in `src/map/map.ts`.

## Why This Works
`?url` makes Vite emit the worker file and return its hashed URL, so the path survives bundling.

## Prevention
- The e2e suite now builds first: the `e2e` script in `package.json` is `npm run build && playwright test`, so a bundle-only break is caught. Do not run Playwright against the dev server alone.
- After upgrading MapLibre, re-check the worker path name.
