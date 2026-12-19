---
title: ICON map files return 404, use ICON only through the point APIs
date: 2026-12-19
category: integration-issues
module: model catalogue
problem_type: integration_issue
component: api_layer
symptoms:
  - "Selecting an ICON map layer gives 404 on the .om file"
root_cause: wrong_api
resolution_type: documentation_update
severity: low
tags: [icon, dwd, om-files, open-meteo]
retire_when: "Open-Meteo publishes ICON .om files on its open bucket; check by requesting a recent run file for dwd_icon"
---

# ICON map files return 404, use ICON only through the point APIs

## Problem
Requests for ICON `.om` map files return 404.

## Solution
Offer ICON only through the point forecast APIs (comparison and meteogram tabs). The `PointModel` comment in `src/data/catalogue.ts` states that ICON lives there because the forecast API serves it everywhere even though its maps may be unavailable. Map `domains` entries for ICON in `MODELS` should be expected to fail.

## Prevention
Before adding a model to the map picker, request one run file for its domain.
