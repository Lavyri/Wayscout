// Thin Leaflet wrapper. The heatmap itself (counts, levels, colours) is computed in C#.
// Base map: OpenFreeMap vector tiles (OpenStreetMap data) rendered by MapLibre inside Leaflet,
// so the label language can be switched without changing tiles.
const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const ATTRIBUTION =
    '<a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> ' +
    '&copy; <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a> ' +
    'Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>';

// English where OSM has an English (or latin) name, otherwise the local name.
const ENGLISH_LABEL = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name:latin"], ["get", "name"]];
const LOCAL_LABEL = ["get", "name"];

let map;
let heatLayer;
let baseMap;
let baseStyleReady = false;
let useLocalNames = false;

export function init(element, localNames) {
    useLocalNames = localNames;
    map = L.map(element, { zoomControl: false, preferCanvas: true }).setView([50.5, 10], 5);
    L.control.zoom({ position: "topright" }).addTo(map);

    const baseLayer = L.maplibreGL({ style: STYLE_URL, attribution: ATTRIBUTION }).addTo(map);
    baseMap = baseLayer.getMaplibreMap();
    baseMap.on("style.load", () => {
        baseStyleReady = true;
        applyLabelLanguage();
    });

    heatLayer = L.layerGroup().addTo(map);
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

// groups: [{ color: "#rrggbb", lines: [[lat, lon, lat, lon, ...], ...] }], ordered coolest first.
export function render(groups, fitToData) {
    heatLayer.clearLayers();
    const renderer = L.canvas({ padding: 0.5 });
    const bounds = L.latLngBounds([]);

    for (const group of groups) {
        const latLngs = group.lines.map(toLatLngs);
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

function toLatLngs(flat) {
    const points = new Array(flat.length / 2);
    for (let i = 0; i < flat.length; i += 2) {
        points[i / 2] = [flat[i], flat[i + 1]];
    }
    return points;
}
