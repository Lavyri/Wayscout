---
date: 2026-11-28
project: Wayscout
tags: [security, dos, heatmap, web-mercator, gpx, bug]
---

# Crafted GPX near the poles froze the heatmap

## Symptom
A 300-point GPX (~30 KB) with points at lat 89.99 alternating between lon 0 and 20 took **91 s** to build the
heatmap in native .NET (far longer in WebAssembly). The activity is stored in IndexedDB, so the freeze repeated on
every page load and even "Delete all data" could not be clicked: a persistent DoS via one shared file.

## Root cause
`HeatmapBuilder.AddCellsAlong` samples every piece at half a cell (12.5 m) **in Web Mercator units**. Mercator
stretches by 1/cos(lat): 20 degrees of longitude at 89.99 deg is only ~390 m on the ground (so `TrackSimplifier`'s
500 m gap limit keeps it) but ~2,300 km in Mercator -> ~183,000 samples per piece. The importer accepted |lat| <= 90.

## Fix
- `GeoMath.IsOnMap`: finite values, |lat| <= 85.05112878 (Web Mercator limit, the map can't show more), |lon| <= 180.
  Used by the GPX importer **and** by `CoordinateCodec.Decode` when stored data is loaded, so legacy or poisoned
  records are cleaned too (the JS conversion of old records only checks |lat| <= 90; .NET drops the rest).
- `HeatmapBuilder`: samples per piece clamped to 512 (valid data needs < 470), non-finite lengths -> 1 sample.
- Regression tests in `tests/Wayscout.Core.Tests/AbuseResistanceTests.cs`.

## Lesson
Any per-segment work proportional to a *projected* length needs a cap, not just a ground-distance limit.
First version of the test stepped in longitude by 0.1 deg (= 2 m at the pole) and passed falsely; the expensive case is
a long step in longitude, which looks short on the ground.

See [[Wayscout heatmap app]], [[One malformed IndexedDB record broke loading all activities]].
