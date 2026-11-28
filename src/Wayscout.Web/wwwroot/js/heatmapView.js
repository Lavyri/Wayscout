// Thin Leaflet wrapper. The heatmap itself (counts, levels, colours) is computed in C#.
// Base map: OpenFreeMap vector tiles (OpenStreetMap data) rendered by MapLibre inside Leaflet with our own
// "basic" style (baseMapStyle.js), so the label language can be switched without changing tiles.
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

let map;
let heatLayer;
let baseMap;
let baseStyleReady = false;
let useLocalNames = false;

export function init(element, localNames) {
    useLocalNames = localNames;
    map = L.map(element, { zoomControl: false, preferCanvas: true }).setView([50.5, 10], 5);
    L.control.zoom({ position: "topright" }).addTo(map);

    const baseLayer = L.maplibreGL({ style: createBaseMapStyle(), attribution: ATTRIBUTION }).addTo(map);
    baseMap = baseLayer.getMaplibreMap();
    baseMap.on("style.load", () => {
        baseStyleReady = true;
        applyLabelLanguage();
    });

    heatLayer = L.layerGroup().addTo(map);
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

// groups: [{ color: "#rrggbb", coordinates: Uint8Array, lineLengths: number[] }], ordered coolest first.
// coordinates are little-endian Int32 microdegrees (lat, lon, ...), see CoordinateCodec in C#.
export function render(groups, fitToData) {
    heatLayer.clearLayers();
    const renderer = L.canvas({ padding: 0.5 });
    const bounds = L.latLngBounds([]);

    for (const group of groups) {
        const latLngs = toLatLngs(group.coordinates, group.lineLengths);
        const polyline = L.polyline(latLngs, {
            color: group.color,
            weight: 3,
            opacity: 0.9,
            lineCap: "round",
            lineJoin: "round",
            interactive: false,
            renderer,
        }).addTo(heatLayer);
        bounds.extend(polyline.getBounds());
    }

    if (fitToData && bounds.isValid()) {
        map.fitBounds(bounds, { padding: [30, 30] });
    }
}

// Builds Leaflet LatLng objects directly, so Leaflet does not have to convert arrays again.
function toLatLngs(bytes, lineLengths) {
    const ints = bytes.byteOffset % 4 === 0
        ? new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2)
        : new Int32Array(bytes.slice().buffer);
    const lines = new Array(lineLengths.length);
    let i = 0;

    for (let l = 0; l < lineLengths.length; l++) {
        const points = new Array(lineLengths[l]);
        for (let p = 0; p < points.length; p++, i += 2) {
            points[p] = new L.LatLng(ints[i] / 1e6, ints[i + 1] / 1e6);
        }
        lines[l] = points;
    }

    return lines;
}
