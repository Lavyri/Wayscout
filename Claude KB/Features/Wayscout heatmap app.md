---
date: 2026-11-28
project: Wayscout
tags: [feature, blazor, leaflet, heatmap, gpx, fit, indexeddb]
---

# Wayscout heatmap app

Blazor WebAssembly (.NET 11) app showing the user's GPX routes as a yellow -> dark red heatmap. Map: Leaflet as the
frame, base map = OpenFreeMap vector tiles (OSM data) rendered by MapLibre inside Leaflet; heat lines drawn by a
second MapLibre map (WebGL) since 2026-11-30, see "Heat drawn with MapLibre".
Solution: `src/Wayscout.Core` (logic, tested), `src/Wayscout.Web` (UI + JS interop), `tests/Wayscout.Core.Tests`.
Live: https://lavyri.github.io/Wayscout/. Git: all work is committed directly on `develop` (user's choice, no
feature branches); `develop` -> `main` by PR, and every push to `main` deploys.

## Key decisions and why
- **Standalone Blazor WASM, no backend**: storage is client-side anyway and no login is wanted -> static hosting.
- **IndexedDB instead of cookies** (user's choice): cookies are ~4 KB each / ~80 KB per site, GPX tracks are 100 KB-MBs.
- **GPX first** (user's choice), **FIT added 2026-11-28** (see below). Apple Health has no web API (HealthKit is native iOS only); the Health app's
  `export.zip` contains `workout-routes/*.gpx` and would be the way to add it. Strava would need OAuth + a backend
  for the client secret. Extension point: `IActivityImporter`.
- **Missing type in GPX**: user picks a fallback type in the import menu (default Other). Parser maps keywords
  (`bik`, `ride`, `run`, ...) and old Strava numeric codes (1, 4, 9, 10).
- **Line-based heat** (user's choice), see below.
- Leaflet loaded from unpkg with SRI. Base map was greyscaled via CSS until 2026-11-28; now an own coloured style, see "Base map style".
- Base map switched from OSM raster tiles to OpenFreeMap vector tiles for the English/local label switch, see
  [[Switchable map label language with OpenFreeMap in Leaflet]].

## Year filter (added 2026-11-28)
- "Years" section in the menu: one checkbox per start year, label `2025 (7)` (format given by the user), newest
  first, "No date (n)" last for activities without a start time. Counts are totals, independent of the type filter
  (same as the type counts). Visible = selected type AND year not hidden.
- `Activity.Year` uses **UTC**: IndexedDB stores start times as UTC ISO strings (`activityStore.js` sanitises them),
  so taking the file's own offset would move a New Year's Eve activity to another year after a reload.
- Home keeps the **hidden** years (`HashSet<int?>`), not the selected ones: years are open-ended, so new years show
  up checked; importing re-shows the imported activities' years (like types). Selection is not persisted.
- CSS list class renamed `.type-filter` -> `.filter-list` (shared by both filters).
- "All" checkbox at the top of both lists (`li.select-all`, separator line): checked only when every listed entry
  is selected; clicking it selects all if any is off, otherwise none. "None" for types clears `_selectedTypes`
  (all-enum set restored on "all"); for years it hides every listed year.
- Checkboxes are green via `accent-color: var(--ui-check)` (#2f9e44, white checkmark); buttons keep the orange accent.
- User reported bullet dots before the checkboxes after the class rename; not reproducible in the browser pane
  (computed `list-style: none`). Likely a stale scoped-CSS bundle (old `.type-filter` rules + new markup). Bullets
  now also suppressed on `li` / `li::marker`; user confirmed gone after a hard reload (so not proven which of the two fixed it).

## Logo / tab icon (added 2026-11-28)
- **Final choice: the first version** (user's decision after seeing an outlined and a calligraphic variant).
  `wwwroot/favicon.svg`: dark rounded tile (#1f2a37), white "W" as a round-capped polyline (width 5), "S" as a
  route stroke (width 5) in the heat colours (vertical gradient #ffd000 -> #f76707 -> #c92a2a), yellow start dot
  at its top, red end dot with white ring at its bottom.
- `wwwroot/icon-192.png` (fallback + apple-touch-icon) is rendered from the same geometry with Pillow (8x
  supersampling); the script is not in the repo. Changing the SVG = redo the PNG to match.
- `index.html`: SVG icon first, then the PNG with `sizes="192x192"`, then `apple-touch-icon`.
- Rejected variants, for reference: (v2) white outline ring around both letters; (v3) "calligraphy" = pointed-pen
  look, width from pressure `thin + (thick-thin) * max(0, dy/len)^0.8` with a cursive W, generated as filled
  per-segment offset polygons (broad-nib width-from-angle did not work: the W's strokes are all near vertical).
- Browser pane: `file://` pages open only as static snapshots (relative images don't load), so SVG checks go
  through the dev server.

## Base map style (added 2026-11-28)
- User wanted the look of **MapTiler Basic**. MapTiler's hosted style needs an API key (and a key in a static site
  is public), so instead `wwwroot/js/baseMapStyle.js` is an **own MapLibre style written from scratch** in that look
  (beige land hsl(47,26%,88%), green woods/parks hsl(82,46%,72%) at partial opacity, water hsl(205,56%,73%), white
  roads with a thin casing only on motorway/trunk/primary, grey labels with white halo, Noto Sans) on the same free
  OpenFreeMap tiles (both use the OpenMapTiles schema). No sprite: no icons/road shields.
- CSS greyscale filter kept as an option (user's request): "Grey map" checkbox in the Map section, off by default,
  not persisted. Class `map-grey` goes on a wrapper `<div class="map-frame">` (`display: contents`), **not** on the
  map div: Leaflet adds its own classes to the map element and a Blazor-bound `class` there would overwrite them.
  Rule in `app.css`: `.map-grey .leaflet-tile-pane { filter: grayscale(1) contrast(0.9) brightness(0.88) }`.
- Coloured map is the default. Heat colours unchanged; the yellow 1x lines are less striking
  on beige than on grey but still readable (checked over Dresden). If contrast becomes a complaint: dark casing under heat lines.
- Glyphs: `https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf` ("Noto Sans Regular/Bold/Italic").
- Label language switch keeps working: it rewrites every symbol layer whose `text-field` mentions `name`.

## FIT import (added 2026-11-28)
- `Import/FitActivityImporter.cs`: own minimal decoder, **not** Garmin's FIT SDK (keeps the WASM download small and
  every read bounds-checked like the GPX path). Decodes only record (20: lat/lon semicircles, timestamp 253),
  event (21: timer stop/stop_all -> new segment), session (18: start_time 2, sport 5), sport (12) and file_id (0: time_created 4).
- Lenient on purpose: CRCs not checked; data size 0 or past the end -> read to end and keep complete messages
  (devices that die mid-ride leave truncated files). Chained FIT files -> one activity each ("name (1)", "name (2)").
  Handles big-endian definitions, developer fields (skipped by size) and compressed-timestamp headers.
- No name in FIT -> file name. Sport map: 1 running, 2/21 cycling/e-bike, 11 walking, 17 hiking, else fallback type.
- Buffers the stream with `CopyToAsync` first: Blazor's browser file stream only supports async reads.
- Tests build FIT bytes with `tests/.../FitTestData.cs` (incl. a random-bytes fuzz test); browser check: build the
  bytes in JS and inject via `DataTransfer` (see "Testing in the browser pane").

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
>1000 selected files crashed the UI (`GetMultipleFiles(max)` throws inside the event handler; limit now checked in Home, raised to 2000 on 2026-11-30 at the user's request),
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
  successful pushes to main, checked via the public Actions API). Caveat: failed runs also consume a number;
  re-runs keep theirs.
- Deploy history (all successful): 1.0.1 first deploy, 1.0.2 security fixes, 1.0.3 version display,
  1.0.4 performance work (binary storage/transfer). Check with
  `curl -s https://api.github.com/repos/Lavyri/Wayscout/actions/runs` (public, no auth needed).

## Performance (2026-11-28)
Measured with 300 synthetic activities / ~1M points, Release build served like Pages, timing via temporary
`Console.WriteLine`/`console.log` + `baseMap.once("idle")`. Before -> after:
load 10.8 s -> 0.3 s, heatmap build 3.4 s -> 1.8 s, prepare+draw 12.3 s -> 0.4-1.3 s, heat visible 27 s -> 4.8 s,
base map drawn 41 s -> 2.3 s, filter change ~15 s -> 1.6 s. Download (3.5 MB gzip) was never the problem.
- Binary storage format 2: `{ id, name, type, startTime, format: 2, coordinates: Uint8Array, segmentLengths }`,
  coordinates Int32 microdegrees (`Geo/CoordinateCodec`). Old records (`segments` JSON arrays) converted and written
  back by `activityStore.js` on load; JS sanitises records so .NET can deserialise the typed array directly.
- Imported points quantized to microdegrees so fingerprints (dedupe) match after reload.
- Heat lines sent to JS as one binary buffer + line lengths per colour; JS builds `L.LatLng` directly.
- `HeatmapBuilder`: projection once per point, no delegates in the smoothing loop, level lookup table. Proven
  identical output against the old implementation (temporary equivalence test, 120 random activities).
- Startup order: init map -> load activities -> `showArea(bounds)` -> `whenBaseMapDrawn()` (idle or 2 s) -> build heat.
  Waiting for the base map first costs nothing overall but shows the map ~3.5 s earlier.
- Not done (options for later): AOT (2x download). Douglas-Peucker and MapLibre heat done 2026-11-30 (below).

## Heat drawn with MapLibre (2026-11-30)
User: ~2000 activities, moving the map was laggy. Measured with 2000 synthetic activities / 3.1M points (Release,
same origin as dev server): Leaflet canvas blocked the page **~200 ms after every pan and 1.5-1.9 s per zoom step**
(re-projects + redraws every point on the main thread). Now 4-12 ms; tiles come from MapLibre's worker, no long tasks.
- `heatmapView.js`: heat = a **second** `L.maplibreGL` in `overlayPane` with an inline style (one GeoJSON source,
  one line layer, `line-color`/`line-sort-key` from feature properties `color`/`order`). One feature
  (MultiLineString) per colour group, coolest first. Separate map, not a layer of the base map, so the "Grey map"
  CSS filter on `.leaflet-tile-pane` does not grey the heat.
- `render()` waits for the heat map's `idle` (10 s fallback) so the busy indicator stays until lines show.
  In a **hidden** browser pane there are no frames, so `idle` only comes via the fallback.
- **GeoJSON handover cost:** `setData(object)` structured-clones millions of `[lon, lat]` arrays on the page
  thread (~2.7 s for 3.1M points incl. deserialise). Passing a Blob **URL** is worse: MapLibre 5's worker sends
  URL-loaded data back to the page (`loadData` returns `data` when `request` is set) -> ~6.5 s of stalls.
  So: object + Douglas-Peucker in JS (1 m, local metres) before building arrays: 3.1M -> 1.9M points,
  stall 3.4 -> 2.3 s, draw 8.5 -> 4.9 s (synthetic tracks have ±2 m jitter; real ones may simplify more or less).
- Still slow on filter changes: the C# `HeatmapBuilder` takes ~8 s for 3.1M points in Release.
- Measuring in a hidden pane: timers are throttled; use a `MessageChannel` ping loop to find main-thread stalls,
  and `maplibreMap.redraw()` to force a synchronous frame. Leaflet map object grabbed by patching
  `L.Map.prototype._fireDOMEvent` and dispatching a click on the container.
See [[Blazor WebAssembly JS interop is slow for large number arrays]].

## Open roads (added 2026-12-06, reworked same day)
- Map toggle "Open roads" (after "City bounds"): ways inside the city bounds that no **drawn** activity used
  (follows type/year filters), in red (#e03131), layer between city bounds and heat lines in the heat MapLibre map.
- **v1 used `baseMap.querySourceFeatures`** -> user reported many ways missing and no detail when zoomed out.
  Causes found: (1) class filter dropped footways/cycleways/paths/service roads (~1/3 of features in a Mitte tile),
  also service roads tagged `access=no` (base map draws them, often foot=permissive); (2) zoomed out the loaded
  tiles only have big roads (z13 already drops most paths, z12 has no service/paths) -> **only z14 is complete**;
  (3) 15 m cells + 3x3 neighbours reached ~40 m, so a walked street 25 m away marked the parallel one as done.
- **Now:** `wwwroot/js/openRoadsWorker.js` (module worker) fetches the base map's **z14 tiles itself** for the view
  (only tiles overlapping a city polygon, nearest first, 6 parallel, cache 3000 tiles), decodes them with own
  `mvt.js` (minimal MVT/protobuf decoder, transportation layer only), filters, clips, compares, simplifies.
  Tile URL template taken from `baseMap.getSource("openmaptiles").tiles[0]` (OpenFreeMap changes it per planet build).
  Max 1500 tiles per view, else Leaflet control hint "zoom in to a city"; progress "loading streets n/N" bottom-left.
- Ways (filter tightened 2026-12-06 on user request): trunk, primary, secondary, tertiary, minor, service, track,
  path; not: motorway, rail/transit/ferry, *_construction, subclass platform/corridor, indoor=1, ramp=1,
  expressway=1, service=driveway/parking_aisle, bridleways without foot/bicycle allowed. **Access:** OpenFreeMap
  tiles carry `access` (only "no"), `foot`, `bicycle` (yes/designated/permissive/destination/dismount/no/
  use_sidepath...). access=no -> out unless foot or bicycle allowed; else out if foot AND bicycle denied.
  Tunnels: not counted/drawn, but kept for routing (underpasses).
- **Sidepaths** (user: "cyclepaths next to a street do not need to be included"): OSM maps sidewalks/cycle tracks
  as separate footway/cycleway ways (streets then often have foot=use_sidepath). No tag on the footway says so,
  so geometric: a footway/cycleway/path sample is a sidepath if a street segment (trunk..minor, same tile) is
  within 22 m and within 25° direction. Leftover pieces < 40 m that are all near streets (crossings, junction
  links) go too. A travelled sidepath sample adds its projected street point to an extra cover set, so riding
  the cycle track counts the street as travelled.
- **"i" button** next to the toggle: km open / total of the **whole city chosen in the dropdown** (user asked
  for city-based instead of view-based). Worker message `cityStats {seq, city}` loads every tile of that city
  (nearest to its middle first, shared cache with view/routes; `city: null` stops), sums each tile's
  open/total metres (only the tile's own area, tiles overlap by their buffer) and restarts when the cover
  changes. Home polls `getCityOpenRoadsStats(city)` every 1 s while the info is open; closing calls
  `stopCityStats`. Measured (test data = one walk): Berlin 485 tiles, 14,569 km counted, ~8 s with warm HTTP
  cache; Leipzig 164 tiles, 3,746 km. The city choice lives in Home (`MapMenu.Cities` = names in
  city-bounds.json) and drives both the count and the route planner.
- **Route planner** (menu panel under the toggle, city dropdown + km, default Berlin/30): only the chosen city.
  Worker loads that city's tiles within 0.33 x length of the start (map centre if in the city, else centre of
  the bbox of the city's largest polygon — Hamburg's bbox includes Neuwerk). Graph = every counted way piece
  clipped to its own tile (Liang-Barsky) with midpoint inside the city; vertices keyed on a 5e-6° grid (same
  z14 pixel grid in both tiles), clipped border ends joined within 3 m (union-find); only the largest connected
  part. Round trip = triangle start->A->B->start, legs by A* with cost = length x (1 - 0.75 x open share) x
  reuse penalty (x5 per use); 10 headings from a random offset (so "Plan another route" differs), each scaled up
  to 3 times to hit the length; most open metres among routes within +-12 % wins. Berlin 30 km: ~5 s.
  Drawn yellow #ffe600 on a black casing + start dot (layers above heat lines); GPX 1.1 `<trk>` download via
  Blob link. Undirected (oneways ignored).
- Test trick: a page's `a.click()` download can be caught from the isolated world with a capturing document
  click listener (`preventDefault`, then `fetch(a.href)` of the blob URL) to check the file without saving it.
- Coverage: heat lines rasterised to 5 m cells (only near city bboxes); way sampled every 10 m, travelled if a
  covered cell lies within 15 m (disc of offsets). Crossed-only (<80 m travelled between open) -> red;
  open < 30 m next to travelled -> dropped. Output = way vertices + stretch ends, Douglas-Peucker at 0.5 px
  (tolerance rounded to powers of 2), lines < 1 px dropped.
- **Hand-over:** one GeoJSON feature per tile (id = x*65536+y), page applies `source.updateData({remove, add})`
  batches every 250 ms. Re-sending everything with `setData` froze the page up to 1.3 s with all of Berlin;
  incremental: 0 long tasks. Worker owns the "what is shown" state, so the page applies every batch regardless
  of seq. **MapLibre 5.24 `updateData` throws** (`getNorth` of undefined in `shouldReloadTile`) for a feature
  with an empty MultiLineString -> tiles without open stretches get no feature, and only added ids are removed.
- All of Berlin: ~481 tiles, ~25-30 s to fill in progressively (tiles 35-540 KB each, est. tens of MB total,
  shared HTTP cache with the base map).
- Gotchas: the dev server serves JS modules under **fingerprinted** URLs (`heatmapView.<hash>.js`, import map)
  fixed at build time -> after editing a `.js` file, restart `dotnet run`; a page reload keeps the old code.
  The worker and `mvt.js` load by plain name (no import map in workers); publish output keeps plain names too.
  In the browser pane `javascript_tool` runs in an isolated world (page `window` globals not visible, page
  `console.log` not captured); pass debug values through the DOM (`document.body.dataset`). Test modules
  without restart by importing a Blob URL of the fetched source. Stopping the dev server can leave the
  `blazor-gateway.dll` child holding the port.

## Where import/draw time goes (measured 2026-11-30, Release, no AOT)
- **Import:** 500 synthetic GPX files (80 MB, 776k points, 1 trkpt per 10 m with ele+time) took **38.7 s**
  (~77 ms/file). Reading + regex-parsing the same files in plain JS: 0.44 s. So the cost is .NET in the WASM
  interpreter (XDocument parsing, per-point objects), not the browser's file API.
- **Heatmap build:** C# `HeatmapBuilder` 2.2 s for those 776k points (8.8 s for 3.1M). A straight JS port of the
  same algorithm (count cells, opening, level split) in the console: **0.40 s** (~5x faster), and in a Web Worker
  it would not block the page at all.
- `wasm-tools` workload is not installed on the dev machine -> builds are interpreted; AOT not tried yet.
- Options weighed: Douglas-Peucker at import (fewer points everywhere; needs a stored-data migration and changes
  fingerprints), AOT (no code change, ~2x download), heatmap/import in a JS worker (fastest, but logic leaves the
  tested C# Core), own vector tiles from a worker via `maplibregl.addProtocol` (removes the GeoJSON clone freeze).

## Streaming GPX parser (2026-11-30)
- `GpxActivityImporter` now uses a sync `XmlReader` over a `MemoryStream` (file copied once with `CopyToAsync`:
  Blazor's file stream is async-only, and XmlReader's async API costs a task per node). No XDocument tree.
  Same 500 files: import **38.7 s -> 13.1 s**; whole import incl. heatmap + drawing 43 s -> 18 s.
- Once a track's start time is found, the rest of every `<trkpt>` is `Skip()`ped unread (ele, time, extensions).
- Behaviour kept and pinned by new tests (written and passing against the old XDocument parser first): one activity
  per `<trk>`, unnamed tracks -> metadata name / file name with "(n)" numbering, first parseable point time (also
  from points with bad coordinates), metadata time fallback, CDATA names, nested extensions ignored, line number in
  XML errors. Only change: a whitespace-only metadata name now falls back to the file name.
- The remaining ~26 ms/file is not yet broken down (file stream interop, simplify/quantize, storing).
