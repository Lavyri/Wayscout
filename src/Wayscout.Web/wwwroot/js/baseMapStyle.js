// MapLibre style for the base map: a calm, light look in the spirit of "MapTiler Basic" (beige land, soft green
// woods, light blue water, white roads, grey labels), built on OpenFreeMap's free OpenMapTiles vector tiles.
// Written from scratch for Wayscout; layer ids/sources follow the OpenMapTiles schema.

const TILES = "https://tiles.openfreemap.org/planet";
const GLYPHS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

const C = {
    land: "hsl(47, 26%, 88%)",
    residential: "hsl(47, 16%, 84%)",
    industrial: "hsl(40, 20%, 84%)",
    green: "hsl(82, 46%, 72%)",
    farmland: "hsl(60, 30%, 86%)",
    sand: "hsl(45, 60%, 85%)",
    ice: "hsl(200, 30%, 96%)",
    water: "hsl(205, 56%, 73%)",
    building: "hsl(40, 18%, 80%)",
    road: "#ffffff",
    roadCasing: "hsl(40, 12%, 78%)",
    path: "hsl(40, 10%, 66%)",
    rail: "hsl(0, 0%, 72%)",
    boundary: "hsl(0, 0%, 62%)",
    text: "hsl(0, 0%, 25%)",
    textMuted: "hsl(0, 0%, 40%)",
    waterText: "hsl(205, 50%, 38%)",
    halo: "rgba(255, 255, 255, 0.85)",
};

const FONT = ["Noto Sans Regular"];
const FONT_BOLD = ["Noto Sans Bold"];
const FONT_ITALIC = ["Noto Sans Italic"];

// Label language is set at runtime (heatmapView.applyLabelLanguage); this is just the initial value.
const NAME = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name:latin"], ["get", "name"]];

const zoomWidth = stops => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops];

function road(id, classes, width, color, { minzoom = 0, paint = {} } = {}) {
    return {
        id,
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        minzoom,
        filter: ["all", ["match", ["get", "class"], classes, true, false], ["!=", ["get", "brunnel"], "tunnel"]],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": color, "line-width": zoomWidth(width), ...paint },
    };
}

export function createBaseMapStyle() {
    return {
        version: 8,
        name: "Wayscout Basic",
        glyphs: GLYPHS,
        sources: { openmaptiles: { type: "vector", url: TILES } },
        layers: [
            { id: "background", type: "background", paint: { "background-color": C.land } },
            {
                id: "landuse-residential", type: "fill", source: "openmaptiles", "source-layer": "landuse",
                filter: ["match", ["get", "class"], ["residential", "suburb", "neighbourhood"], true, false],
                paint: { "fill-color": C.residential, "fill-opacity": 0.7 },
            },
            {
                id: "landuse-industrial", type: "fill", source: "openmaptiles", "source-layer": "landuse",
                filter: ["match", ["get", "class"], ["industrial", "commercial", "retail", "railway"], true, false],
                paint: { "fill-color": C.industrial, "fill-opacity": 0.6 },
            },
            {
                id: "landcover-farmland", type: "fill", source: "openmaptiles", "source-layer": "landcover",
                filter: ["==", ["get", "class"], "farmland"],
                paint: { "fill-color": C.farmland, "fill-opacity": 0.5 },
            },
            {
                id: "landcover-grass", type: "fill", source: "openmaptiles", "source-layer": "landcover",
                filter: ["match", ["get", "class"], ["grass", "wetland"], true, false],
                paint: { "fill-color": C.green, "fill-opacity": 0.45 },
            },
            {
                id: "landcover-wood", type: "fill", source: "openmaptiles", "source-layer": "landcover",
                filter: ["==", ["get", "class"], "wood"],
                paint: { "fill-color": C.green, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 12, 0.8] },
            },
            {
                id: "landcover-sand", type: "fill", source: "openmaptiles", "source-layer": "landcover",
                filter: ["==", ["get", "class"], "sand"],
                paint: { "fill-color": C.sand, "fill-opacity": 0.6 },
            },
            {
                id: "landcover-ice", type: "fill", source: "openmaptiles", "source-layer": "landcover",
                filter: ["==", ["get", "class"], "ice"],
                paint: { "fill-color": C.ice, "fill-opacity": 0.8 },
            },
            {
                id: "park", type: "fill", source: "openmaptiles", "source-layer": "park",
                paint: { "fill-color": C.green, "fill-opacity": 0.35 },
            },
            {
                id: "waterway", type: "line", source: "openmaptiles", "source-layer": "waterway",
                filter: ["!=", ["get", "brunnel"], "tunnel"],
                layout: { "line-cap": "round" },
                paint: {
                    "line-color": C.water,
                    "line-width": zoomWidth([8, ["match", ["get", "class"], "river", 1, 0.5], 18, ["match", ["get", "class"], "river", 12, 3]]),
                },
            },
            {
                id: "water", type: "fill", source: "openmaptiles", "source-layer": "water",
                filter: ["!=", ["get", "brunnel"], "tunnel"],
                paint: { "fill-color": C.water },
            },
            {
                id: "aeroway", type: "fill", source: "openmaptiles", "source-layer": "aeroway", minzoom: 11,
                filter: ["==", ["geometry-type"], "Polygon"],
                paint: { "fill-color": C.industrial, "fill-opacity": 0.6 },
            },
            {
                id: "building", type: "fill", source: "openmaptiles", "source-layer": "building", minzoom: 13,
                paint: { "fill-color": C.building, "fill-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 15, 0.8] },
            },
            {
                id: "boundary-state", type: "line", source: "openmaptiles", "source-layer": "boundary",
                filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
                layout: { "line-join": "round" },
                paint: { "line-color": C.boundary, "line-dasharray": [3, 2], "line-width": zoomWidth([4, 0.6, 12, 1.5]) },
            },
            {
                id: "boundary-country", type: "line", source: "openmaptiles", "source-layer": "boundary",
                filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1], ["!=", ["get", "disputed"], 1]],
                layout: { "line-join": "round", "line-cap": "round" },
                paint: { "line-color": C.boundary, "line-width": zoomWidth([3, 0.8, 12, 2.5]) },
            },
            road("road-path", ["path", "track"], [14, 0.5, 18, 2], C.path, { minzoom: 14, paint: { "line-dasharray": [2, 1.5] } }),
            {
                id: "railway", type: "line", source: "openmaptiles", "source-layer": "transportation", minzoom: 11,
                filter: ["all", ["match", ["get", "class"], ["rail", "transit"], true, false], ["!=", ["get", "brunnel"], "tunnel"]],
                paint: { "line-color": C.rail, "line-width": zoomWidth([11, 0.6, 18, 2]) },
            },
            // Thin casing only on the bigger roads, so white roads stay readable on light areas.
            road("road-major-casing", ["motorway", "trunk", "primary"], [6, 1, 18, 26], C.roadCasing, { minzoom: 6 }),
            road("road-minor", ["minor", "service"], [12, 0.5, 18, 14], C.road, { minzoom: 12 }),
            road("road-secondary", ["secondary", "tertiary"], [8, 0.5, 18, 20], C.road, { minzoom: 8 }),
            road("road-major", ["motorway", "trunk", "primary"], [5, 0.6, 18, 24], C.road),
            {
                id: "water-name", type: "symbol", source: "openmaptiles", "source-layer": "water_name",
                filter: ["==", ["geometry-type"], "Point"],
                layout: { "text-field": NAME, "text-font": FONT_ITALIC, "text-size": 12, "text-max-width": 6 },
                paint: { "text-color": C.waterText, "text-halo-color": C.halo, "text-halo-width": 1 },
            },
            {
                id: "road-name", type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", minzoom: 13,
                layout: {
                    "text-field": NAME, "text-font": FONT, "symbol-placement": "line",
                    "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10, 18, 13],
                },
                paint: { "text-color": C.textMuted, "text-halo-color": C.halo, "text-halo-width": 1.5 },
            },
            {
                id: "place-minor", type: "symbol", source: "openmaptiles", "source-layer": "place", minzoom: 10,
                filter: ["match", ["get", "class"], ["village", "hamlet", "suburb", "neighbourhood", "quarter"], true, false],
                layout: {
                    "text-field": NAME, "text-font": FONT, "text-max-width": 8,
                    "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 16, 14],
                },
                paint: { "text-color": C.textMuted, "text-halo-color": C.halo, "text-halo-width": 1.2 },
            },
            {
                id: "place-town", type: "symbol", source: "openmaptiles", "source-layer": "place", minzoom: 7,
                filter: ["==", ["get", "class"], "town"],
                layout: {
                    "text-field": NAME, "text-font": FONT, "text-max-width": 8,
                    "text-size": ["interpolate", ["linear"], ["zoom"], 7, 11, 14, 16],
                },
                paint: { "text-color": C.text, "text-halo-color": C.halo, "text-halo-width": 1.2 },
            },
            {
                id: "place-city", type: "symbol", source: "openmaptiles", "source-layer": "place", minzoom: 4,
                filter: ["==", ["get", "class"], "city"],
                layout: {
                    "text-field": NAME, "text-font": FONT, "text-max-width": 8,
                    "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 8, 14, 14, 20],
                    "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
                },
                paint: { "text-color": C.text, "text-halo-color": C.halo, "text-halo-width": 1.5 },
            },
            {
                id: "place-state", type: "symbol", source: "openmaptiles", "source-layer": "place", minzoom: 4, maxzoom: 8,
                filter: ["==", ["get", "class"], "state"],
                layout: { "text-field": NAME, "text-font": FONT, "text-size": 11, "text-transform": "uppercase", "text-letter-spacing": 0.1 },
                paint: { "text-color": C.textMuted, "text-halo-color": C.halo, "text-halo-width": 1 },
            },
            {
                id: "place-country", type: "symbol", source: "openmaptiles", "source-layer": "place", maxzoom: 9,
                filter: ["==", ["get", "class"], "country"],
                layout: {
                    "text-field": NAME, "text-font": FONT_BOLD, "text-max-width": 6,
                    "text-size": ["interpolate", ["linear"], ["zoom"], 2, 11, 6, 15],
                },
                paint: { "text-color": C.text, "text-halo-color": C.halo, "text-halo-width": 1.5 },
            },
        ],
    };
}
