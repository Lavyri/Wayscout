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

// "Open ways" / "Open roads": ways (all streets and paths) or roads (cycleable streets only) inside the selected
// city's bounds that none of the drawn activities used, in red. Only that one city is loaded.
// Worked out in openRoadsWorker.js from the base map's own vector tiles at their most detailed level, so every
// footway and side street shows at any zoom. Recomputed when the map has moved and when the heat lines change.
const OPEN_ROADS_SOURCE = "open-roads";
const OPEN_ROADS_LAYER = "open-roads-lines";
// Simplification tolerance for the red lines, in screen pixels: finer detail would not show.
const OPEN_ROADS_TOLERANCE_PX = 0.5;
const LEAFLET_METERS_PER_PIXEL_AT_ZOOM_0 = 156543.03392;

// Round trip over open roads, planned by the same worker; drawn above the heat lines, downloadable as GPX.
const ROUTE_SOURCE = "route";
const ROUTE_CASING_LAYER = "route-casing";
const ROUTE_LAYER = "route-line";
const ROUTE_START_LAYER = "route-start";

// The last imported activity: gold on a dark casing, above the heat lines and below a planned route.
const HIGHLIGHT_SOURCE = "highlight";
const HIGHLIGHT_CASING_LAYER = "highlight-casing";
const HIGHLIGHT_LAYER = "highlight-line";
const HIGHLIGHT_COLOR = "#ffc400";

let map;
let baseMap;
let heatMap;
let heatReady;
let baseStyleReady = false;
let useLocalNames = false;
let useLowHeat = false;
let cityBoundsData;
let cityBoundsShown = false;
let heatLines = [];
let openRoadsOn = false;
let openRoadsMode = null; // "ways", "roads" or null (off)
let openRoadsWorker = null;
let openRoadsSeq = 0;
let openRoadsCoverSent = false;
let openRoadsStatus = null;
const openRoadsStatusText = { view: null, route: null };
// Whole-city counts for the "i" next to the toggle: { seq, city, done, total, failed, openMeters, totalMeters }.
let cityStats = null;
let cityStatsSeq = 0;
// Planned round trip: { coordinates: [[lon, lat], ...], lengthMeters, openMeters, city }.
let route = null;
let routeSeq = 0;
let routeRequest = null; // { seq, resolve, reject } of the route being planned

export function init(element, localNames, lowHeat, cityBounds, openRoads, city) {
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
    map.on("moveend", () => {
        if (openRoadsOn) {
            requestOpenRoads();
        }
    });
    if (cityBounds) {
        setCityBounds(true);
    }
    if (openRoads) {
        setOpenRoads(openRoads, city);
    }
}

function createHeatStyle() {
    return {
        version: 8,
        sources: {
            [HEAT_SOURCE]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
            [CITY_BOUNDS_SOURCE]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
            [OPEN_ROADS_SOURCE]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
            [HIGHLIGHT_SOURCE]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
            [ROUTE_SOURCE]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        },
        layers: [{
            id: CITY_BOUNDS_LAYER,
            type: "line",
            source: CITY_BOUNDS_SOURCE,
            layout: { visibility: "none", "line-join": "round" },
            // line-dasharray is in multiples of the line width: 3 width-long dashes, 2 width-long gaps.
            paint: { "line-color": "#000000", "line-width": 4, "line-dasharray": [3, 2], "line-opacity": 0.85 },
        }, {
            // Under the heat lines: where a heat line ends on a red street, the travelled part stays on top.
            id: OPEN_ROADS_LAYER,
            type: "line",
            source: OPEN_ROADS_SOURCE,
            layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
            paint: {
                "line-color": "#e03131",
                // Thin when zoomed out: with every footway drawn, the network is dense.
                "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.5, 12, 1, 15, 2.5, 17, 3.5],
                "line-opacity": 0.9,
            },
        }, {
            id: "heat-lines",
            type: "line",
            source: HEAT_SOURCE,
            // Coolest first: higher sort keys are drawn on top.
            layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "order"] },
            paint: { "line-color": ["get", "color"], ...heatPaint() },
        }, {
            id: HIGHLIGHT_CASING_LAYER,
            type: "line",
            source: HIGHLIGHT_SOURCE,
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
                "line-color": "#3d2a00",
                "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3.5, 15, 7],
                "line-opacity": 0.8,
            },
        }, {
            id: HIGHLIGHT_LAYER,
            type: "line",
            source: HIGHLIGHT_SOURCE,
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": HIGHLIGHT_COLOR, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 15, 4] },
        }, {
            // Planned route on top of everything: bright yellow on a black casing, visible on red, violet and
            // the light base map alike.
            id: ROUTE_CASING_LAYER,
            type: "line",
            source: ROUTE_SOURCE,
            filter: ["==", ["geometry-type"], "LineString"],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#111111", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 15, 8] },
        }, {
            id: ROUTE_LAYER,
            type: "line",
            source: ROUTE_SOURCE,
            filter: ["==", ["geometry-type"], "LineString"],
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#ffe600", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2, 15, 4.5] },
        }, {
            id: ROUTE_START_LAYER,
            type: "circle",
            source: ROUTE_SOURCE,
            filter: ["==", ["geometry-type"], "Point"],
            paint: { "circle-radius": 6, "circle-color": "#ffe600", "circle-stroke-color": "#111111", "circle-stroke-width": 3 },
        }],
    };
}

function heatPaint() {
    return useLowHeat ? LOW_HEAT_PAINT : HEAT_PAINT;
}

const openLabel = () => openRoadsMode === "roads" ? "Open roads" : "Open ways";

// Loaded once, the first time "City bounds", "Open ways" or "Open roads" is turned on; shared by all.
function loadCityBounds() {
    cityBoundsData ??= fetch(new URL(CITY_BOUNDS_URL, document.baseURI)).then(response => {
        if (!response.ok) {
            throw new Error(`City bounds could not be loaded (HTTP ${response.status}).`);
        }
        return response.json();
    }).catch(error => {
        cityBoundsData = undefined; // try again next time
        throw error;
    });
    return cityBoundsData;
}

export async function setCityBounds(show) {
    await heatReady;
    if (show && !cityBoundsShown) {
        heatMap.getSource(CITY_BOUNDS_SOURCE).setData(await loadCityBounds());
        cityBoundsShown = true;
    }
    heatMap.setLayoutProperty(CITY_BOUNDS_LAYER, "visibility", show ? "visible" : "none");
}

// mode: "ways", "roads" or null (off); city: the one city to load (a name from the city bounds).
export async function setOpenRoads(mode, city) {
    await heatReady;
    const show = mode === "ways" || mode === "roads";
    if (show && openRoadsMode && mode !== openRoadsMode) {
        clearRoute(); // planned for the other mode
    }
    openRoadsMode = show ? mode : null;
    if (show && !openRoadsWorker) {
        const bounds = await loadCityBounds();
        // The base map's tile URL template (OpenFreeMap changes it with every planet update).
        const tileUrl = await baseMapTileUrl();
        openRoadsWorker = new Worker(new URL("./openRoadsWorker.js", import.meta.url), { type: "module" });
        openRoadsWorker.onmessage = onOpenRoadsMessage;
        openRoadsWorker.onerror = event => showOpenRoadsStatus("view", `${openLabel()} failed: ${event.message ?? "worker error"}`);
        openRoadsWorker.postMessage({ type: "init", tileUrl, bounds });
    }
    openRoadsOn = show;
    heatMap.setLayoutProperty(OPEN_ROADS_LAYER, "visibility", show ? "visible" : "none");
    if (show) {
        openRoadsWorker.postMessage({ type: "settings", mode, city });
        if (!openRoadsCoverSent) {
            sendOpenRoadsCover();
        }
        requestOpenRoads();
    } else {
        openRoadsSeq++; // drops results still on their way
        openRoadsWorker?.postMessage({ type: "view", seq: openRoadsSeq, south: 0, west: 0, north: 0, east: 0, tolerance: 0 });
        stopCityStats();
        showOpenRoadsStatus("view", null);
        clearRoute();
    }
}

function baseMapTileUrl() {
    return new Promise(resolve => {
        const read = () => baseMap.getSource("openmaptiles")?.tiles?.[0];
        if (read()) {
            resolve(read());
            return;
        }
        const check = () => {
            if (read()) {
                baseMap.off("sourcedata", check);
                resolve(read());
            }
        };
        baseMap.on("sourcedata", check);
    });
}

// Heat lines as one transferable buffer, for the worker to know where activities went.
function sendOpenRoadsCover() {
    let total = 0;
    for (const line of heatLines) {
        total += line.length * 2;
    }
    const coordinates = new Float64Array(total);
    const lineLengths = new Uint32Array(heatLines.length);
    let offset = 0;
    heatLines.forEach((line, i) => {
        for (const [lon, lat] of line) {
            coordinates[offset++] = lon;
            coordinates[offset++] = lat;
        }
        lineLengths[i] = line.length;
    });
    openRoadsWorker.postMessage({ type: "cover", coordinates, lineLengths }, [coordinates.buffer, lineLengths.buffer]);
    openRoadsCoverSent = true;
}

function requestOpenRoads() {
    if (!openRoadsWorker) {
        return;
    }
    const bounds = map.getBounds();
    const metersPerPixel = LEAFLET_METERS_PER_PIXEL_AT_ZOOM_0 * Math.cos(map.getCenter().lat * Math.PI / 180)
        / 2 ** map.getZoom();
    openRoadsWorker.postMessage({
        type: "view",
        seq: ++openRoadsSeq,
        south: bounds.getSouth(),
        west: bounds.getWest(),
        north: bounds.getNorth(),
        east: bounds.getEast(),
        tolerance: metersPerPixel * OPEN_ROADS_TOLERANCE_PX,
    });
}

function onOpenRoadsMessage({ data }) {
    if (data.type === "tiles") {
        // Always applied: the worker tracks what the source holds, so skipping one would leave stale tiles.
        heatMap.getSource(OPEN_ROADS_SOURCE).updateData({
            remove: data.remove,
            add: data.add.map(tile => ({
                type: "Feature",
                id: tile.id,
                properties: {},
                geometry: { type: "MultiLineString", coordinates: toLonLatLines(tile.coordinates, tile.lineLengths) },
            })),
        });
        return;
    }
    if (data.type === "cityStats") {
        if (cityStats && data.seq === cityStats.seq) {
            Object.assign(cityStats, data);
        }
        return;
    }
    if (data.type.startsWith("route")) {
        onRouteMessage(data);
        return;
    }
    if (data.seq !== openRoadsSeq || !openRoadsOn) {
        return; // for an older view
    }
    if (data.type === "progress") {
        const failed = data.failed > 0 ? `, ${data.failed} failed` : "";
        showOpenRoadsStatus("view", data.done < data.total || data.failed > 0
            ? `${openLabel()}: loading streets ${data.done}/${data.total}${failed}`
            : null);
    } else if (data.type === "tooMany") {
        showOpenRoadsStatus("view", `${openLabel()}: zoom in to see them`);
    }
}

// Open and total km of the whole city (a name from the city bounds), whatever is in view. The first call for a
// city starts counting in the worker (it loads all the city's street tiles); later calls return the counts so
// far: { done, total, failed, openKm, totalKm } (done < total while counting).
export function getCityOpenRoadsStats(city) {
    if (!openRoadsWorker || !openRoadsOn) {
        return { done: 0, total: 0, failed: 0, openKm: 0, totalKm: 0 };
    }
    if (cityStats?.city !== city) {
        cityStats = { seq: ++cityStatsSeq, city, done: 0, total: 1, failed: 0, openMeters: 0, totalMeters: 0 };
        openRoadsWorker.postMessage({ type: "cityStats", seq: cityStats.seq, city });
    }
    return {
        done: cityStats.done,
        total: cityStats.total,
        failed: cityStats.failed,
        openKm: cityStats.openMeters / 1000,
        totalKm: cityStats.totalMeters / 1000,
    };
}

// Stops counting (the info was closed), so no more tiles are loaded for it.
export function stopCityStats() {
    cityStats = null;
    openRoadsWorker?.postMessage({ type: "cityStats", seq: ++cityStatsSeq, city: null });
}

// Plans a round trip of about `km` inside the city, from the map centre if it lies in that city (else from the
// city centre), over as many open roads as possible. Resolves to { lengthKm, openKm, fromCentre } once it is
// drawn; a newer request rejects the older one.
export function generateRoute(city, km) {
    if (!openRoadsWorker || !openRoadsOn) {
        return Promise.reject(new Error("Turn on Open ways or Open roads first."));
    }
    routeRequest?.reject(new Error("Replaced by a newer route request."));
    const seq = ++routeSeq;
    const centre = map.getCenter();
    return new Promise((resolve, reject) => {
        routeRequest = { seq, city, resolve, reject };
        showOpenRoadsStatus("route", "Route: loading streets…");
        openRoadsWorker.postMessage({ type: "route", seq, city, lon: centre.lng, lat: centre.lat, meters: km * 1000 });
    });
}

function onRouteMessage(data) {
    if (!routeRequest || data.seq !== routeRequest.seq) {
        return;
    }
    if (data.type === "routeProgress") {
        showOpenRoadsStatus("route", `Route: ${data.text}`);
        return;
    }
    const request = routeRequest;
    routeRequest = null;
    showOpenRoadsStatus("route", null);
    if (data.type === "routeError") {
        request.reject(new Error(data.message));
        return;
    }
    const coordinates = toLonLatLines(data.coordinates, [data.coordinates.length / 2])[0];
    route = { coordinates, lengthMeters: data.lengthMeters, openMeters: data.openMeters, city: request.city };
    heatMap.getSource(ROUTE_SOURCE).setData({
        type: "FeatureCollection",
        features: [
            { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } },
            { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: coordinates[0] } },
        ],
    });
    const lons = coordinates.map(c => c[0]), lats = coordinates.map(c => c[1]);
    map.fitBounds([[Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]], { padding: [40, 40] });
    request.resolve({ lengthKm: data.lengthMeters / 1000, openKm: data.openMeters / 1000, fromCentre: data.fromCentre });
}

export function clearRoute() {
    routeRequest?.reject(new Error("Route cancelled."));
    routeRequest = null;
    routeSeq++;
    openRoadsWorker?.postMessage({ type: "route-cancel" });
    showOpenRoadsStatus("route", null);
    route = null;
    heatMap?.getSource(ROUTE_SOURCE)?.setData({ type: "FeatureCollection", features: [] });
}

// Saves the planned route as a GPX track (what navigation apps and watches import).
export function downloadRoute() {
    if (!route) {
        return;
    }
    const km = Math.round(route.lengthMeters / 1000);
    const date = new Date().toISOString().slice(0, 10);
    const name = `Wayscout open roads ${route.city} ${km} km`;
    const points = route.coordinates
        .map(([lon, lat]) => `      <trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"/>`)
        .join("\n");
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Wayscout" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${escapeXml(name)}</name>
    <time>${new Date().toISOString()}</time>
  </metadata>
  <trk>
    <name>${escapeXml(name)}</name>
    <trkseg>
${points}
    </trkseg>
  </trk>
</gpx>
`;
    const url = URL.createObjectURL(new Blob([gpx], { type: "application/gpx+xml" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `wayscout-open-roads-${route.city.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-")}-${km}km-${date}.gpx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeXml(text) {
    return text.replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
}

function toLonLatLines(coordinates, lineLengths) {
    const lines = new Array(lineLengths.length);
    let offset = 0;
    for (let l = 0; l < lines.length; l++) {
        const points = new Array(lineLengths[l]);
        for (let p = 0; p < points.length; p++, offset += 2) {
            points[p] = [coordinates[offset], coordinates[offset + 1]];
        }
        lines[l] = points;
    }
    return lines;
}

// Small text box at the bottom left of the map, one line for the view and one for route planning; null clears
// the line, the box hides when both are empty.
function showOpenRoadsStatus(slot, line) {
    openRoadsStatusText[slot] = line;
    const text = [openRoadsStatusText.view, openRoadsStatusText.route].filter(Boolean).join("\n");
    if (!openRoadsStatus) {
        const Status = L.Control.extend({
            onAdd: () => L.DomUtil.create("div", "open-roads-status"),
        });
        openRoadsStatus = new Status({ position: "bottomleft" }).addTo(map);
    }
    const element = openRoadsStatus.getContainer();
    element.textContent = text ?? "";
    element.hidden = !text;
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

    heatLines = features.flatMap(feature => feature.geometry.coordinates);
    openRoadsCoverSent = false;
    if (openRoadsOn && openRoadsWorker) {
        sendOpenRoadsCover(); // the worker recomputes its current view
    }

    if (fitToData && bounds.south <= bounds.north) {
        map.fitBounds([[bounds.south, bounds.west], [bounds.north, bounds.east]], { padding: [30, 30] });
    }

    await drawn;
}

// One activity's segments (same binary format as a render group) drawn in gold; null coordinates remove it.
export async function showHighlight(coordinates, lineLengths) {
    await heatReady;
    const features = coordinates && lineLengths?.length
        ? [{
            type: "Feature",
            properties: {},
            geometry: {
                type: "MultiLineString",
                coordinates: toLines(coordinates, lineLengths, { south: 90, west: 180, north: -90, east: -180 }),
            },
        }]
        : [];
    heatMap.getSource(HIGHLIGHT_SOURCE).setData({ type: "FeatureCollection", features });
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
