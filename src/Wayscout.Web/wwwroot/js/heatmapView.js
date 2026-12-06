// Thin Leaflet wrapper. The heatmap itself (counts, levels, colours) is computed in C#.
// Base map: OpenFreeMap vector tiles (OpenStreetMap data) rendered by MapLibre inside Leaflet with our own
// "basic" style (baseMapStyle.js), so the label language can be switched without changing tiles.
// Heat lines: a second MapLibre map in Leaflet's overlay pane. MapLibre cuts the lines into tiles in a web
// worker, simplifies them per zoom level and draws them with WebGL, so panning and zooming stay smooth with
// millions of points (Leaflet's canvas renderer re-projected and redrew every point after each move).
// It is a separate map (not a layer of the base map) so the "Grey map" CSS filter on the tile pane keeps
// the heat colours.
import { createBaseMapStyle } from "./baseMapStyle.js";

const ATTRIBUTION =
    '<a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> ' +
    '&copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> ' +
    'Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>';

// English where OSM has an English (or latin) name, otherwise the local name.
const ENGLISH_LABEL = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name:latin"], ["get", "name"]];
const LOCAL_LABEL = ["get", "name"];

// Heavy work (heatmap) waits until the base map has drawn, but never longer than this.
const BASE_MAP_WAIT_MS = 2000;

const HEAT_SOURCE = "heat";

// Resolves at the latest after this long, so the busy indicator never hangs on a missing "idle" event.
const HEAT_DRAWN_WAIT_MS = 10000;

// "Low heat": paths shared by many activities get thinner, so the base map (streets, labels) stays readable
// under the busy areas. Lines used by up to LOW_HEAT_FULL_COUNT activities keep the normal width; from there
// the width shrinks to LOW_HEAT_MIN_WIDTH at LOW_HEAT_THIN_COUNT activities and above.
const HEAT_WIDTH = 3;
const LOW_HEAT_FULL_COUNT = 10;
const LOW_HEAT_THIN_COUNT = 30;
const LOW_HEAT_MIN_WIDTH = 0.75;
const HEAT_PAINT = { "line-width": HEAT_WIDTH, "line-opacity": 0.9 };
const LOW_HEAT_PAINT = {
    "line-width": ["interpolate", ["linear"], ["get", "count"],
        LOW_HEAT_FULL_COUNT, HEAT_WIDTH,
        LOW_HEAT_THIN_COUNT, LOW_HEAT_MIN_WIDTH],
    "line-opacity": 0.9,
};

// "City bounds": official borders of a few German cities, from OpenStreetMap (boundary relations, simplified).
// Loaded only the first time the setting is turned on. Drawn under the heat lines so routes stay visible.
const CITY_BOUNDS_SOURCE = "city-bounds";
const CITY_BOUNDS_LAYER = "city-bounds-lines";
const CITY_BOUNDS_URL = "data/city-bounds.json";

let map;
let baseMap;
let heatMap;
let heatReady;
let baseStyleReady = false;
let useLocalNames = false;
let useLowHeat = false;
let cityBoundsLoaded = false;

export function init(element, localNames, lowHeat, cityBounds) {
    useLocalNames = localNames;
    useLowHeat = lowHeat;
    map = L.map(element, { zoomControl: false }).setView([50.5, 10], 5);
    L.control.zoom({ position: "topright" }).addTo(map);

    const baseLayer = L.maplibreGL({ style: createBaseMapStyle(), attribution: ATTRIBUTION }).addTo(map);
    baseMap = baseLayer.getMaplibreMap();
    baseMap.on("style.load", () => {
        baseStyleReady = true;
        applyLabelLanguage();
    });

    heatMap = L.maplibreGL({ style: createHeatStyle(), pane: "overlayPane", interactive: false })
        .addTo(map)
        .getMaplibreMap();
    heatReady = new Promise(resolve => heatMap.once("load", resolve));
    if (cityBounds) {
        setCityBounds(true);
    }
}

function createHeatStyle() {
    return {
        version: 8,
        sources: {
            [HEAT_SOURCE]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
            [CITY_BOUNDS_SOURCE]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        },
        layers: [{
            id: CITY_BOUNDS_LAYER,
            type: "line",
            source: CITY_BOUNDS_SOURCE,
            layout: { visibility: "none", "line-join": "round" },
            // line-dasharray is in multiples of the line width: 3 width-long dashes, 2 width-long gaps.
            paint: { "line-color": "#000000", "line-width": 4, "line-dasharray": [3, 2], "line-opacity": 0.85 },
        }, {
            id: "heat-lines",
            type: "line",
            source: HEAT_SOURCE,
            // Coolest first: higher sort keys are drawn on top.
            layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "order"] },
            paint: { "line-color": ["get", "color"], ...heatPaint() },
        }],
    };
}

function heatPaint() {
    return useLowHeat ? LOW_HEAT_PAINT : HEAT_PAINT;
}

export async function setCityBounds(show) {
    await heatReady;
    if (show && !cityBoundsLoaded) {
        cityBoundsLoaded = true;
        // Absolute URL: MapLibre loads it in a worker, which does not know the page's base address.
        heatMap.getSource(CITY_BOUNDS_SOURCE).setData(new URL(CITY_BOUNDS_URL, document.baseURI).href);
    }
    heatMap.setLayoutProperty(CITY_BOUNDS_LAYER, "visibility", show ? "visible" : "none");
}

export async function setLowHeat(lowHeat) {
    useLowHeat = lowHeat;
    await heatReady;
    for (const [property, value] of Object.entries(heatPaint())) {
        heatMap.setPaintProperty("heat-lines", property, value);
    }
}

export function showArea(south, west, north, east) {
    map.fitBounds([[south, west], [north, east]], { padding: [30, 30], animate: false });
}

// .NET runs on the page's only thread: starting the heatmap only after the base map has drawn (or the timeout)
// means the map shows up first instead of after all the work.
export function whenBaseMapDrawn() {
    return new Promise(resolve => {
        setTimeout(resolve, BASE_MAP_WAIT_MS);
        requestAnimationFrame(() => baseMap.loaded() && !baseMap.isMoving() ? resolve() : baseMap.once("idle", resolve));
    });
}

export function setLocalNames(localNames) {
    useLocalNames = localNames;
    if (baseStyleReady) {
        applyLabelLanguage();
    }
}

function applyLabelLanguage() {
    const label = useLocalNames ? LOCAL_LABEL : ENGLISH_LABEL;
    for (const layer of baseMap.getStyle().layers) {
        const field = layer.type === "symbol" ? layer.layout?.["text-field"] : undefined;
        // Only place/street names; road shields (route numbers) keep their own field.
        if (field && JSON.stringify(field).includes('"name')) {
            baseMap.setLayoutProperty(layer.id, "text-field", label);
        }
    }
}

// groups: [{ color: "#rrggbb", coordinates: Uint8Array, lineLengths: number[], minCount: number }],
// ordered coolest first. minCount = fewest activities sharing any of the group's lines.
// coordinates are little-endian Int32 microdegrees (lat, lon, ...), see CoordinateCodec in C#.
// Resolves once the heat lines are on screen (MapLibre tiles them in a worker).
export async function render(groups, fitToData) {
    await heatReady;
    const bounds = { south: 90, west: 180, north: -90, east: -180 };
    const features = groups.map((group, order) => ({
        type: "Feature",
        properties: { color: group.color, order, count: group.minCount },
        geometry: { type: "MultiLineString", coordinates: toLines(group.coordinates, group.lineLengths, bounds) },
    }));

    const drawn = new Promise(resolve => {
        setTimeout(resolve, HEAT_DRAWN_WAIT_MS);
        heatMap.once("idle", resolve);
    });
    // Passed as an object, not a URL: MapLibre sends URL-loaded data back from the worker, which costs more.
    heatMap.getSource(HEAT_SOURCE).setData({ type: "FeatureCollection", features });

    if (fitToData && bounds.south <= bounds.north) {
        map.fitBounds([[bounds.south, bounds.west], [bounds.north, bounds.east]], { padding: [30, 30] });
    }

    await drawn;
}

// GeoJSON lines ([lon, lat] pairs), simplified; extends bounds on the way.
function toLines(bytes, lineLengths, bounds) {
    const ints = bytes.byteOffset % 4 === 0
        ? new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2)
        : new Int32Array(bytes.slice().buffer);
    const lines = new Array(lineLengths.length);
    let start = 0;

    for (let l = 0; l < lineLengths.length; l++) {
        const count = lineLengths[l];
        const keep = simplify(ints, start, count);
        const points = [];
        for (let p = 0, i = start * 2; p < count; p++, i += 2) {
            if (!keep[p]) {
                continue;
            }
            const lat = ints[i] / 1e6;
            const lon = ints[i + 1] / 1e6;
            points.push([lon, lat]);
            if (lat < bounds.south) bounds.south = lat;
            if (lat > bounds.north) bounds.north = lat;
            if (lon < bounds.west) bounds.west = lon;
            if (lon > bounds.east) bounds.east = lon;
        }
        lines[l] = points;
        start += count;
    }

    return lines;
}

// Douglas-Peucker: marks the points to keep so no dropped point is further than SIMPLIFY_METERS from the line.
// Every point becomes a small JS array that MapLibre copies to its worker on the page's thread, so fewer
// points means a shorter freeze when the heatmap changes.
const SIMPLIFY_METERS = 1;
const MICRODEGREE_METERS = 0.11132;

function simplify(ints, start, count) {
    const keep = new Uint8Array(count);
    if (count === 0) {
        return keep;
    }
    keep[0] = keep[count - 1] = 1;

    // Local equirectangular projection in metres; plenty accurate over one track.
    const xScale = MICRODEGREE_METERS * Math.cos(ints[start * 2] / 1e6 * Math.PI / 180);
    const x = p => ints[(start + p) * 2 + 1] * xScale;
    const y = p => ints[(start + p) * 2] * MICRODEGREE_METERS;
    const toleranceSq = SIMPLIFY_METERS * SIMPLIFY_METERS;
    const stack = [0, count - 1];

    while (stack.length > 0) {
        const last = stack.pop();
        const first = stack.pop();
        const ax = x(first), ay = y(first);
        const dx = x(last) - ax, dy = y(last) - ay;
        const lengthSq = dx * dx + dy * dy;
        let maxSq = 0;
        let index = -1;

        for (let p = first + 1; p < last; p++) {
            const px = x(p) - ax, py = y(p) - ay;
            const t = lengthSq > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSq)) : 0;
            const ex = px - t * dx, ey = py - t * dy;
            const distSq = ex * ex + ey * ey;
            if (distSq > maxSq) {
                maxSq = distSq;
                index = p;
            }
        }

        if (maxSq > toleranceSq) {
            keep[index] = 1;
            stack.push(first, index, index, last);
        }
    }

    return keep;
}
