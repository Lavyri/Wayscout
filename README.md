# Wayscout

Interactive heatmap of your own routes (cycling, running, walking, …) on OpenStreetMap.
Paths you used once are light violet; the more often you used them, the darker they get, up to deep purple.

- **Import** GPX and FIT files (several at once; FIT is the binary format of Garmin, Wahoo and most bike computers). Files without an activity type get the type chosen in the menu.
- **Filter** by activity type; the heat is recomputed for the visible activities only. "Other (All)" holds
  everything that isn't cycling, running, walking or hiking.
- **Filter by year**: one checkbox per start year, newest first, with the number of activities, e.g. `2025 (7)`.
  Activities without a start time are listed as "No date". Combines with the type filter.
- Both filters have an **All** checkbox at the top to select or deselect every entry at once.
- **Color by activity type** (checkbox in the menu): each type gets its own heatmap in its own colour, from light
  (rarely used) to dark (often used): cycling blue, running red, walking pink, hiking green, other violet.
  Heat is then counted per type ("how often did I *run* here"), with one legend row per type.
- **Low heat** (menu): paths shared by many activities are drawn thinner, so streets and labels under busy
  areas stay readable. Up to 10 activities keep the normal width; it then shrinks to a quarter at 30 or more.
  Only changes how the lines are drawn; no recomputation.
- **Map labels** are in English by default; tick **Local names** in the menu to see names in the local language.
- **Grey map** (menu): shows the base map in greyscale, so the heat colours stand out more.
- **City bounds** (menu): draws the official borders of Berlin, Munich, Leipzig, Dresden, Hamburg and Frankfurt am
  Main as thick black dashed lines. The borders are OpenStreetMap boundary relations, simplified and bundled in
  `wwwroot/data/city-bounds.json` (loaded only when the setting is first turned on).
- **Version:** the small **i** in the bottom-right corner of the map shows the deployed version.
- **No login.** Everything stays in your browser (IndexedDB). "Delete all data" in the menu removes it.

## Run

Requires the .NET 11 SDK.

```powershell
dotnet run --project src/Wayscout.Web --launch-profile http
```

Then open http://localhost:5084. Tests: `dotnet test`.

The app is a standalone Blazor WebAssembly app: `dotnet publish src/Wayscout.Web -c Release` produces static files
(`bin/Release/net11.0/publish/wwwroot`) that can be hosted anywhere, no server code needed.

## Deployment

Every push to `main` runs [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml): tests, publish,
then deploy to GitHub Pages at https://lavyri.github.io/Wayscout/ (it can also be started by hand under Actions).
The workflow sets `<base href>` to `/Wayscout/`, adds `404.html` and `.nojekyll` (otherwise `_framework/` is hidden)
and drops the precompressed `.br`/`.gz` files, which Pages doesn't use.
Each deploy is versioned `1.0.<n>`, where `n` is the workflow's run number, i.e. the number of deploys so far
(a failed run still uses up its number; re-running a run keeps it). Local builds show `0.0.0-dev`. Requires Settings -> Pages -> Source = GitHub Actions.

Data imported on the live site is stored in that browser for `lavyri.github.io`, separate from local runs.

## Structure

| Project | Responsibility |
|---|---|
| `src/Wayscout.Core` | Domain model, file import, heatmap computation. No UI or browser dependencies; unit-tested. |
| `src/Wayscout.Web` | Blazor WebAssembly UI, IndexedDB storage and the map (Leaflet + MapLibre; thin JS interop in `wwwroot/js`). |
| `tests/Wayscout.Core.Tests` | xUnit tests for the core. |

### Performance notes

- Track coordinates are stored and passed between JavaScript and .NET as **binary** (`CoordinateCodec`: Int32
  microdegrees, ~0.1 m), never as JSON number arrays, which WebAssembly parses very slowly. Data saved by older
  versions is converted automatically on first load.
- At startup the map first moves to your routes and waits (max. 2 s) until the base map is drawn; only then the
  heatmap is computed, so the map is visible early even though .NET shares the page's single thread.
- Measured with 300 activities / ~1M points (Release build): heatmap visible after ~4.8 s instead of ~27 s,
  base map after ~2.3 s instead of ~41 s, filter changes ~1.6 s instead of ~15 s.

### How the heatmap works (`HeatmapBuilder`)

1. The map is split into ~25 m grid cells; each cell counts how many *different* activities passed through it
   (riding the same street twice in one activity counts once).
2. Each piece of a track takes the count of its cell. Counts are smoothed along the track, so crossing a busy road
   at a junction does not create a hot spot.
3. Counts are mapped to 8 levels on a log scale (so one very busy road doesn't make everything else look barely used) and
   consecutive pieces of the same level are merged into polylines.
4. `HeatLayerBuilder` builds one such heatmap (combined) or one per activity type; colours come from
   `IHeatColorPalette` (`DefaultHeatColorPalette`, gradients via `GradientColorScale`).

## Extending

| To add… | Do this |
|---|---|
| A file format (TCX, …) | Implement `IActivityImporter` and register it in `Program.cs`. The import service and file picker pick it up automatically. |
| A data source (Strava API, …) | Produce `Activity` objects and save them with `IActivityRepository`. |
| An activity type | Add it to `ActivityType`, a keyword in `ActivityTypeParser` if needed, and its colours in `DefaultHeatColorPalette`. |
| Other colours or storage | Implement `IHeatColorPalette` / `IActivityRepository` and swap the registration. |

## Notes

- **Apple Health** has no web API (HealthKit only works inside native iOS apps), so it can't be imported from directly.
- **Cookies** hold only ~4 KB each, too little for GPS tracks, so IndexedDB is used instead (same privacy model:
  per browser, no account).
- The base map is OpenStreetMap data as vector tiles from [OpenFreeMap](https://openfreemap.org) (free, no API key),
  rendered with MapLibre GL inside Leaflet. Vector tiles carry every name variant (`name`, `name:en`, …), which is what
  makes the English/local switch possible; the standard OSM raster tiles only show local names.
- The map style (`wwwroot/js/baseMapStyle.js`) is Wayscout's own, modelled on the calm look of MapTiler Basic
  (beige land, soft green woods, light blue water, white roads). MapTiler's own style would need an API key.
