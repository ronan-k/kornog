---
title: Open-Meteo bills requests for fewer than 14 days as 14 days
date: 2026-12-19
category: best-practices
module: point client
problem_type: best_practice
component: api_layer
applies_when:
  - "Budgeting calls against the free-tier weighted limit"
  - "Choosing forecast_days for a panel"
tags: [open-meteo, rate-limit, cost, forecast-days]
retire_when: "Open-Meteo changes its weighted-call pricing; check the pricing and API documentation pages"
---

# Open-Meteo bills requests for fewer than 14 days as 14 days

## Context
The free tier counts weighted calls per IP. This session verified that any request asking for fewer than 14 days is billed as 14 days (finding from today's live testing).

## Guidance
- Asking for 3 or 7 days saves no weight compared with 14. Ask for what the panel needs, but do not count on a discount.
- Merge series into one request where possible: the cost scales with variables x models x members.
- `estimateCost` in `src/data/point-client.ts` and its header comment model the cost as `locations x max(1, series / 10 x days / 14)`, which scales linearly with days. That conflicts with today's finding and may under-estimate short requests. This run could not change product code: whoever owns the client should treat a day count below 14 as 14 in that formula and add a test.

## Why This Matters
The local ledger enforces conservative ceilings from this estimate, so under-estimation lets the app exceed the real limit and hit rate-limit errors.

## When to Apply
Any new panel or tool that adds a point-API request.
