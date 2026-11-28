---
date: 2026-11-28
project: Wayscout
tags: [feature, blazor, leaflet, heatmap, gpx, indexeddb]
---

# Wayscout heatmap app

Blazor WebAssembly (.NET 11) app showing the user's GPX routes as a yellow -> dark red heatmap on OSM (Leaflet).
Solution: `src/Wayscout.Core` (logic, tested), `src/Wayscout.Web` (UI + JS interop), `tests/Wayscout.Core.Tests`.

## Key decisions and why
- **Standalone Blazor WASM, no backend**: storage is client-side anyway and no login is wanted -> static hosting.
- **IndexedDB instead of cookies** (user's choice): cookies are ~4 KB each / ~80 KB per site, GPX tracks are 100 KB-MBs.
- **GPX only for now** (user's choice). Apple Health has no web API (HealthKit is native iOS only); the Health app's
  `export.zip` contains `workout-routes/*.gpx` and would be the way to add it. Strava would need OAuth + a backend
  for the client secret. Extension point: `IActivityImporter`.
- **Missing type in GPX**: user picks a fallback type in the import menu (default Other). Parser maps keywords
  (`bik`, `ride`, `run`, ...) and old Strava numeric codes (1, 4, 9, 10).
- **Line-based heat** (user's choice), see below.
- Leaflet loaded from unpkg with SRI; base map greyscaled via CSS (`.leaflet-tile-pane` filter) so its coloured roads don't clash with the heat.
- Base map switched from OSM raster tiles to OpenFreeMap vector tiles for the English/local label switch, see
  [[Switchable map label language with OpenFreeMap in Leaflet]].

## Heat algorithm (non-obvious parts)
1. Count distinct activities per ~25 m Web Mercator grid cell (rasterise each segment at half-cell steps).
2. Colour each track piece by its midpoint cell count. **Problem found:** where two paths cross, the junction cell
   counts both -> hot dots and an inflated max (legend said 10x when nothing was used 10x).
   **Fix:** morphological opening (sliding min, then max, radius 3 pieces) on the counts along each track. Removes
   spikes shorter than the window, keeps long shared stretches at full value. MaxCount is taken *after* smoothing.
3. Log-scale levels (8) so one very busy road doesn't make everything else yellow.
4. Pieces merged into polylines per level; drawn as one multi-polyline per (level, colour), coolest first (hot on top).

## Colour modes (added 2026-11-28)
- Checkbox "Color by activity type" -> `HeatColorMode.ByActivityType`. `HeatLayerBuilder` then builds **one heatmap
  per type**, so counts and MaxCount are per type (decision: "how often did I run here", each type uses its full
  light->dark range). Combined mode = one layer, yellow->red.
- Hues (user's choice): cycling blue, running red, walking pink, hiking green. Other: violet (my pick, user didn't specify).
- Light ends must be fairly saturated: pale pink/lavender/mint were nearly invisible on the greyscaled map. Raised twice
  on user feedback; current light ends: yellow #ffd000, blue #4dabf7, red #ff6b6b, pink #f783ac, green #40c057, violet #9775fa.
  Map greyscale filter also darkened to brightness(0.88).
- Across layers, lines are drawn ordered by level, so busy paths are on top regardless of type.
- "Other" is shown as "Other (All)" via `ActivityTypeDisplay.ToDisplayName()` (Web); stored value stays `Other`.

## Gotchas hit
- Dedupe fingerprint must be computed **after** track simplification, since stored tracks are simplified.
- Razor: a `string` component parameter written without `@` (`Status="_status"`) is a literal string.
- The `<InputFile>` must stay in the DOM while files are read (menu is hidden with `hidden`, not `@if`).
- [[Blazor JS interop splits a typed array into separate arguments]]
- [[Blazor WebAssembly exception messages show resource keys]]
- .NET 11 analyzer BL0016 (unguarded JS interop) suppressed in the Web csproj; errors handled in `Home.RunBusyAsync`.

## Testing in the browser pane
No file chooser there: build `File` objects in JS, put them into a `DataTransfer`, assign to
`input[type=file].files` and dispatch `change`. Blazor's `InputFile` picks that up.

## Deployment (added 2026-11-28)
- GitHub Pages via `.github/workflows/deploy-pages.yml`, triggered by pushes to **main** (user's choice; work happens
  on `develop`, merged to `main` by PR) and manually. URL: https://lavyri.github.io/Wayscout/
- Pages prep in the workflow: `<base href="/">` -> `/<repo>/` (sed + grep guard so a template change fails the build),
  `404.html` copy, `.nojekyll` (Jekyll hides `_framework/`), delete `.br`/`.gz` (Pages ignores them; they'd keep the old base href).
- Verified locally by applying the same steps to a Release publish and serving it under `/Wayscout/` with
  `python -m http.server` (serves `.wasm` as `application/wasm`): load, JS modules, import and IndexedDB all work.
- All project sites under `lavyri.github.io` share one origin -> shared IndexedDB namespace (DB name `wayscout`).

## Security review (2026-11-28, after going live)
Fixed: [[Crafted GPX near the poles froze the heatmap]] (persistent DoS), [[One malformed IndexedDB record broke loading all activities]],
>1000 selected files crashed the UI (`GetMultipleFiles(max)` throws inside the event handler; limit now checked in Home),
explicit `DtdProcessing.Ignore` + `XmlResolver = null` (defaults were already safe, tests now guard it),
workflow least privilege (`permissions: {}`, build job read-only, Pages/OIDC only in deploy job, `persist-credentials: false`,
repo name via env var), `rel="noopener noreferrer"` on attribution links.
Checked, no issue: no HTML/eval sinks (Blazor escapes text, names never rendered), SRI on all CDN scripts,
`dotnet list package --vulnerable` clean, no PDBs/config in publish output, workflow has no PR-triggered runs.
Accepted/not fixable on Pages: no CSP/frame-ancestors headers (meta CSP would need a per-build hash of Blazor's inline
importmap), shared `lavyri.github.io` origin, tile requests reveal viewed areas to OpenFreeMap.

## Version display (added 2026-11-28)
- `Components/VersionInfo.razor`: "i" button bottom-right on the map (above Leaflet's attribution), toggles
  "Wayscout Version x". Reads `AssemblyInformationalVersionAttribute` of the Web assembly.
- csproj default `<Version>0.0.0-dev</Version>` + `IncludeSourceRevisionInInformationalVersion=false` (otherwise
  .NET appends `+<commit sha>`). Workflow publishes with `-p:Version="1.0.${DEPLOY_NUMBER}"`, `DEPLOY_NUMBER` =
  `github.run_number`; a `-p:` global property overrides the csproj value.
- Decision: deploy count = run number of the deploy workflow. When added there had been exactly 2 runs (both
  successful pushes to main, checked via the public Actions API), so the next deploy is 1.0.3. Caveat: failed runs
  also consume a number; re-runs keep theirs.
