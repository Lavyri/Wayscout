// Thin Leaflet wrapper. The heatmap itself (counts, levels, colours) is computed in C#.
let map;
let heatLayer;

export function init(element) {
    map = L.map(element, { zoomControl: false, preferCanvas: true }).setView([50.5, 10], 5);
    L.control.zoom({ position: "topright" }).addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    heatLayer = L.layerGroup().addTo(map);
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
