---
date: 2026-11-28
project: Wayscout
tags: [maps, leaflet, maplibre, openfreemap, osm, labels, i18n]
---

# Switchable map label language with OpenFreeMap in Leaflet

Goal: OSM-based base map with English labels by default and a toggle for local names, keeping Leaflet.

## What does NOT work (as of 2026-11)
- `tile.openstreetmap.org` raster tiles: local names only, no language option.
- CARTO basemaps (`basemaps.cartocdn.com`): tiles now render "API KEY REQUIRED".
- Wikimedia `osm-intl` (has `?lang=`): restricted to Wikimedia projects.

## What works
OpenFreeMap vector tiles (free, no key, OpenMapTiles schema with `name`, `name_en`, `name:en`, `name:latin`, ...),
rendered by MapLibre GL inside Leaflet via `@maplibre/maplibre-gl-leaflet`:

```js
const layer = L.maplibreGL({ style: "https://tiles.openfreemap.org/styles/liberty", attribution: "..." }).addTo(map);
const gl = layer.getMaplibreMap();
gl.on("style.load", () => { /* set text-field on symbol layers */ });
```
- English: `["coalesce", ["get","name:en"], ["get","name_en"], ["get","name:latin"], ["get","name"]]`; local: `["get","name"]`.
- Only change symbol layers whose `text-field` references `name` (road shields use `ref`).
- The GL container goes into Leaflet's `tilePane`, so a CSS filter on `.leaflet-tile-pane` greyscales only the base map.

## Gotchas
- **maplibre-gl 6.x ships ESM only** (`dist/*.mjs`); the Leaflet binding needs the global `maplibregl` from the UMD
  build -> use maplibre-gl **5.x** (`dist/maplibre-gl.js`, used 5.24.1).
- `map.getLayoutProperty(id, "text-field")` **throws** for layers without layout (e.g. background). Read
  `layer.layout?.["text-field"]` from `getStyle().layers` and filter `layer.type === "symbol"` instead.
- Vector tiles load noticeably slower than raster on first view; the map is blank for a few seconds.
- `maplibre-gl-leaflet` 0.1.x **ignores the `attribution` option**: it builds the Leaflet attribution from the
  style's sources (`source.attribution`, filled from the TileJSON once its metadata loads). With an own style object
  the credit therefore appears a moment after load, not immediately.
- An own style can be passed as an object (`style: createBaseMapStyle()`); source `{ type: "vector", url: "https://tiles.openfreemap.org/planet" }`.
- **Testing in the Claude browser pane:** while the pane is hidden, MapLibre inside Leaflet may not paint tiles
  (only the background colour) until the map is moved/zoomed. A blank map there is not necessarily a style bug:
  probe the style in a throwaway `new maplibregl.Map(...)` and check `queryRenderedFeatures()` layer ids.
- SRI hashes for unpkg files can be computed in the browser on the unpkg origin:
  `crypto.subtle.digest("SHA-384", await (await fetch(url)).arrayBuffer())` -> base64.

Used in [[Wayscout heatmap app]] (`src/Wayscout.Web/wwwroot/js/heatmapView.js`).
