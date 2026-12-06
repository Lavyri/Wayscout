// "Open roads" worker: finds the streets and ways inside the city bounds that none of the drawn activities used.
// Streets come from the same OpenFreeMap vector tiles as the base map, always at zoom 14 (the most detailed level,
// the only one with all footways and cycleways), whatever the map's zoom, so the detail stays when zoomed out.
// Runs in a worker: loading and decoding hundreds of tiles would otherwise freeze the page.
//
// The page keeps one GeoJSON feature per tile in MapLibre and applies the changes this worker sends, so
// only new or changed tiles are copied (re-sending everything froze the page for >1 s with all of Berlin).
//
// Messages in:  { type: "init", tileUrl, bounds }  tile URL template ({z}/{x}/{y}) and the city-bounds GeoJSON
//               { type: "cover", coordinates: Float64Array [lon, lat, ...], lineLengths: Uint32Array }  heat lines
//               { type: "view", seq, south, west, north, east, tolerance }  map view; tolerance in metres
// Messages out: { type: "progress", seq, done, total, failed }
//               { type: "tooMany", seq, total }  view needs more than MAX_TILES tiles
//               { type: "tiles", remove: id[], add: [{ id, coordinates, lineLengths }] }
//                 changes to the shown tiles (always applied, in order, whatever the seq)
import { decodeLayer } from "./mvt.js";

const TILE_ZOOM = 14;
// Whole Berlin is ~500 tiles. Above this (e.g. all of Germany in view) nothing is loaded: the lines would be
// invisible anyway and it would mean hundreds of MB.
const MAX_TILES = 1500;
const PARALLEL_REQUESTS = 6;
const TILE_CACHE_SIZE = 3000;
// Finished tiles are sent in batches at most this often.
const SEND_INTERVAL_MS = 250;

// Which ways count: everything the base map draws as a road or path. OpenMapTiles classes; "minor" = residential,
// unclassified, living streets; "service" includes driveways and parking aisles (also those tagged access=no:
// the base map draws them and many allow pedestrians); "path" = footways, cycleways, paths, pedestrian zones,
// steps. Left out: motorways (closed to bikes and pedestrians), railways, ferries, construction sites, tunnels
// (not drawn on the base map), railway platforms and indoor corridors.
const WAY_CLASSES = new Set(["trunk", "primary", "secondary", "tertiary", "minor", "service", "track", "path"]);
const SKIPPED_SUBCLASSES = new Set(["platform", "corridor"]);

// Tracks are rasterised to small cells; a way point counts as travelled if a track passed within about
// TRAVELLED_METERS. Covers GPS error, but not the next parallel way (in cities sidewalks, roads and service
// roads are often only 10-25 m apart; a wider radius marked untravelled streets next to walked ones as done).
const COVER_CELL_METERS = 5;
const TRAVELLED_METERS = 15;
const NEIGHBOUR_OFFSETS = (() => {
    const radius = TRAVELLED_METERS / COVER_CELL_METERS;
    const offsets = [];
    for (let dx = -Math.ceil(radius); dx <= Math.ceil(radius); dx++) {
        for (let dy = -Math.ceil(radius); dy <= Math.ceil(radius); dy++) {
            if (dx * dx + dy * dy <= radius * radius) {
                offsets.push([dx, dy]);
            }
        }
    }
    return offsets;
})();
const SAMPLE_METERS = 10;
// A travelled stretch shorter than this between two open ones is where an activity only crossed the street.
const CROSSING_METERS = 80;
// Open stretches shorter than this next to a travelled one are junction or GPS noise, not drawn.
const MIN_OPEN_METERS = 30;
const MAX_SAMPLES_PER_PIECE = 2000;
const METERS_PER_DEGREE = 111320;
// Fixed scale for longitude so cells are the same everywhere (the cities lie between 48° and 54° N).
const LON_SCALE = Math.cos(51 * Math.PI / 180);
const BOUNDS_BAND_DEGREES = 0.01;

let tileUrl = null;
let cities = []; // [{ box, polygons }]
let boundsIndex = null;
let cover = new Set();
let coverVersion = 0;
const tiles = new Map(); // "x/y" -> Promise<ways: Float64Array[]>  ([lon, lat, ...] per way)
const openByTile = new Map(); // "x/y" -> { coverVersion, lines: Float64Array[] }  open stretches, unsimplified
// "x/y" -> { stamp, hasFeature }: what the page shows for the tile (stamp = cover version + tolerance).
const shown = new Map();
let current = null; // the view being worked on
let batch = { remove: [], add: [] };
let sendTimer = null;

self.onmessage = ({ data }) => {
    if (data.type === "init") {
        tileUrl = data.tileUrl;
        boundsIndex = indexBounds(data.bounds);
    } else if (data.type === "cover") {
        cover = buildCover(data.coordinates, data.lineLengths);
        coverVersion++;
        if (current) {
            startView(current.view);
        }
    } else if (data.type === "view") {
        startView(data);
    }
};

const tileId = key => {
    const [x, y] = key.split("/").map(Number);
    return x * 65536 + y;
};

// Tolerances are rounded to powers of two, so a small zoom change does not resend every tile.
const toleranceStep = tolerance => tolerance > 0 ? 2 ** Math.round(Math.log2(tolerance)) : 0;

function startView(view) {
    const keys = tilesInView(view);
    const tolerance = toleranceStep(view.tolerance);
    const stamp = `${coverVersion}:${tolerance}`;
    const job = { view, seq: view.seq, keys, tolerance, stamp, done: 0, failed: 0 };
    current = job;

    const tooMany = keys.length > MAX_TILES;
    const wanted = new Set(tooMany ? [] : keys);
    for (const [key, { hasFeature }] of [...shown]) {
        if (!wanted.has(key)) {
            if (hasFeature) {
                batch.remove.push(tileId(key));
            }
            shown.delete(key);
        }
    }
    scheduleSend(0);

    if (tooMany) {
        self.postMessage({ type: "tooMany", seq: job.seq, total: keys.length });
        return;
    }
    const todo = keys.filter(key => shown.get(key)?.stamp !== stamp);
    job.done = keys.length - todo.length;
    const progress = () => self.postMessage(
        { type: "progress", seq: job.seq, done: job.done, total: keys.length, failed: job.failed });
    progress();

    let next = 0;
    const worker = async () => {
        while (current === job && next < todo.length) {
            const key = todo[next++];
            let open = null;
            try {
                open = openStretches(key, await loadTile(key));
            } catch {
                job.failed++;
            }
            if (current !== job) {
                return;
            }
            job.done++;
            if (open) {
                addToBatch(key, open, job);
            }
            progress();
        }
    };
    for (let i = 0; i < PARALLEL_REQUESTS; i++) {
        worker();
    }
}

// The tile's open stretches, simplified for the zoom, as one feature (replacing the one shown, if any).
function addToBatch(key, open, job) {
    const lines = [];
    let total = 0;
    for (const line of open.lines) {
        const simplified = simplify(line, job.tolerance);
        // Shorter than a pixel: would not show.
        if (job.tolerance > 0 && lineMeters(simplified) < job.tolerance * 2) {
            continue;
        }
        lines.push(simplified);
        total += simplified.length;
    }
    const coordinates = new Float64Array(total);
    const lineLengths = new Uint32Array(lines.length);
    let offset = 0;
    lines.forEach((line, i) => {
        coordinates.set(line, offset);
        offset += line.length;
        lineLengths[i] = line.length / 2;
    });

    const id = tileId(key);
    if (shown.get(key)?.hasFeature) {
        batch.remove.push(id);
    }
    // No feature for a tile without open stretches: MapLibre's updateData fails on empty geometries.
    const hasFeature = lines.length > 0;
    if (hasFeature) {
        batch.add.push({ id, coordinates, lineLengths });
    }
    shown.set(key, { stamp: job.stamp, hasFeature });
    scheduleSend(SEND_INTERVAL_MS);
}

function scheduleSend(delay) {
    if (sendTimer !== null && delay > 0) {
        return;
    }
    clearTimeout(sendTimer);
    sendTimer = setTimeout(() => {
        sendTimer = null;
        if (batch.remove.length === 0 && batch.add.length === 0) {
            return;
        }
        const transfer = batch.add.flatMap(tile => [tile.coordinates.buffer, tile.lineLengths.buffer]);
        self.postMessage({ type: "tiles", ...batch }, transfer);
        batch = { remove: [], add: [] };
    }, delay);
}

function lineMeters(line) {
    let total = 0;
    for (let i = 2; i < line.length; i += 2) {
        total += meters(line[i - 2], line[i - 1], line[i], line[i + 1]);
    }
    return total;
}

// ---- Tiles ----

const tileX = (lon, n) => Math.floor((lon + 180) / 360 * n);
const tileY = (lat, n) => {
    const rad = lat * Math.PI / 180;
    return Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * n);
};
const tileLon = (x, n) => x / n * 360 - 180;
const tileLat = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;

// Zoom-14 tiles in view that overlap a city, nearest to the view centre first.
function tilesInView({ south, west, north, east }) {
    if (!boundsIndex) {
        return [];
    }
    const n = 2 ** TILE_ZOOM;
    const keys = new Set();
    for (const city of cities) {
        const s = Math.max(south, city.box.south), w = Math.max(west, city.box.west);
        const nn = Math.min(north, city.box.north), e = Math.min(east, city.box.east);
        if (s > nn || w > e) {
            continue;
        }
        for (let x = tileX(w, n); x <= tileX(e, n); x++) {
            for (let y = tileY(nn, n); y <= tileY(s, n); y++) {
                if (tileTouchesCity(x, y, n, city)) {
                    keys.add(`${x}/${y}`);
                }
            }
        }
    }
    const cx = tileX((west + east) / 2, n), cy = tileY((south + north) / 2, n);
    return [...keys].sort((a, b) => distance(a) - distance(b));

    function distance(key) {
        const [x, y] = key.split("/").map(Number);
        return (x - cx) ** 2 + (y - cy) ** 2;
    }
}

// The tile overlaps the city if a border vertex lies in it or one of 9 points spread over it is inside.
function tileTouchesCity(x, y, n, city) {
    const w = tileLon(x, n), e = tileLon(x + 1, n), north = tileLat(y, n), s = tileLat(y + 1, n);
    for (let i = 0; i <= 2; i++) {
        for (let j = 0; j <= 2; j++) {
            if (insideBounds(w + (e - w) * i / 2, s + (north - s) * j / 2)) {
                return true;
            }
        }
    }
    for (const ring of city.polygons.flat()) {
        for (const [lon, lat] of ring) {
            if (lon >= w && lon <= e && lat >= s && lat <= north) {
                return true;
            }
        }
    }
    return false;
}

function loadTile(key) {
    let promise = tiles.get(key);
    if (!promise) {
        promise = fetchWays(key);
        tiles.set(key, promise);
        promise.catch(() => tiles.delete(key)); // try again next time
        if (tiles.size > TILE_CACHE_SIZE) {
            const oldest = tiles.keys().next().value;
            tiles.delete(oldest);
            openByTile.delete(oldest);
        }
    }
    return promise;
}

async function fetchWays(key) {
    const [x, y] = key.split("/").map(Number);
    const url = tileUrl.replace("{z}", TILE_ZOOM).replace("{x}", x).replace("{y}", y);
    const response = await fetch(url);
    if (response.status === 204 || response.status === 404) {
        return []; // no data here (e.g. water)
    }
    if (!response.ok) {
        throw new Error(`Tile ${key}: HTTP ${response.status}`);
    }
    const layer = decodeLayer(new Uint8Array(await response.arrayBuffer()), "transportation");
    const n = 2 ** TILE_ZOOM;
    const ways = [];
    for (const { properties: p, lines } of layer.features) {
        if (!WAY_CLASSES.has(p.class) || p.brunnel === "tunnel" || SKIPPED_SUBCLASSES.has(p.subclass)
            || p.indoor === 1 || p.indoor === true) {
            continue;
        }
        for (const line of lines) {
            const way = new Float64Array(line.length);
            for (let i = 0; i < line.length; i += 2) {
                way[i] = tileLon(x + line[i] / layer.extent, n);
                way[i + 1] = tileLat(y + line[i + 1] / layer.extent, n);
            }
            ways.push(way);
        }
    }
    return ways;
}

// ---- Coverage ----

const cellX = lon => Math.floor(lon * METERS_PER_DEGREE * LON_SCALE / COVER_CELL_METERS);
const cellY = lat => Math.floor(lat * METERS_PER_DEGREE / COVER_CELL_METERS);
// Unique and exact as a double: |cellX|, |cellY| < 2^21 for any longitude/latitude.
const cellKey = (x, y) => (x + 2097152) * 4194304 + (y + 2097152);

function meters(lon1, lat1, lon2, lat2) {
    const dx = (lon2 - lon1) * METERS_PER_DEGREE * Math.cos(lat1 * Math.PI / 180);
    const dy = (lat2 - lat1) * METERS_PER_DEGREE;
    return Math.sqrt(dx * dx + dy * dy);
}

// Cells crossed by the heat lines (the activities passing the filters), only near the cities.
function buildCover(coordinates, lineLengths) {
    const cells = new Set();
    let start = 0;
    for (const length of lineLengths) {
        for (let i = start + 2; i < start + length * 2; i += 2) {
            const lon1 = coordinates[i - 2], lat1 = coordinates[i - 1];
            const lon2 = coordinates[i], lat2 = coordinates[i + 1];
            if (!nearCity(Math.min(lon1, lon2), Math.min(lat1, lat2), Math.max(lon1, lon2), Math.max(lat1, lat2))) {
                continue;
            }
            const steps = Math.min(MAX_SAMPLES_PER_PIECE,
                Math.max(1, Math.ceil(meters(lon1, lat1, lon2, lat2) / (COVER_CELL_METERS / 2))));
            for (let s = 0; s <= steps; s++) {
                const t = s / steps;
                cells.add(cellKey(cellX(lon1 + (lon2 - lon1) * t), cellY(lat1 + (lat2 - lat1) * t)));
            }
        }
        start += length * 2;
    }
    return cells;
}

const CITY_MARGIN_DEGREES = 0.01;

function nearCity(west, south, east, north) {
    return cities.some(({ box }) => east >= box.west - CITY_MARGIN_DEGREES && west <= box.east + CITY_MARGIN_DEGREES
        && north >= box.south - CITY_MARGIN_DEGREES && south <= box.north + CITY_MARGIN_DEGREES);
}

function isTravelled(lon, lat) {
    const x = cellX(lon), y = cellY(lat);
    for (const [dx, dy] of NEIGHBOUR_OFFSETS) {
        if (cover.has(cellKey(x + dx, y + dy))) {
            return true;
        }
    }
    return false;
}

const OUTSIDE = 0, TRAVELLED = 1, OPEN = 2;

function openStretches(key, ways) {
    const cached = openByTile.get(key);
    if (cached?.coverVersion === coverVersion) {
        return cached;
    }
    const lines = [];
    for (const way of ways) {
        addOpenStretches(way, lines);
    }
    const open = { coverVersion, lines };
    openByTile.set(key, open);
    return open;
}

// Samples the way every SAMPLE_METERS, classifies each sample and adds the open stretches to `out`
// (only the way's own vertices plus the stretch ends: the samples in between lie on straight pieces).
function addOpenStretches(way, out) {
    const lons = [], lats = [], distance = [], state = [], isVertex = [];
    const add = (lon, lat, d, vertex) => {
        lons.push(lon);
        lats.push(lat);
        distance.push(d);
        state.push(!insideBounds(lon, lat) ? OUTSIDE : isTravelled(lon, lat) ? TRAVELLED : OPEN);
        isVertex.push(vertex);
    };

    add(way[0], way[1], 0, true);
    let total = 0;
    for (let i = 2; i < way.length; i += 2) {
        const lon0 = way[i - 2], lat0 = way[i - 1], lon = way[i], lat = way[i + 1];
        const length = meters(lon0, lat0, lon, lat);
        const steps = Math.min(MAX_SAMPLES_PER_PIECE, Math.max(1, Math.ceil(length / SAMPLE_METERS)));
        for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            add(lon0 + (lon - lon0) * t, lat0 + (lat - lat0) * t, total + length * t, s === steps);
        }
        total += length;
    }

    // Runs of equal state: [first, last, state].
    const runs = [];
    for (let i = 0; i < state.length; i++) {
        if (i > 0 && state[i] === state[i - 1]) {
            runs[runs.length - 1][1] = i;
        } else {
            runs.push([i, i, state[i]]);
        }
    }
    const runLength = run => distance[run[1]] - distance[run[0]] + SAMPLE_METERS;

    // Only crossed: short travelled stretch with open way on both sides.
    for (let r = 1; r + 1 < runs.length; r++) {
        if (runs[r][2] === TRAVELLED && runs[r - 1][2] === OPEN && runs[r + 1][2] === OPEN
            && runLength(runs[r]) < CROSSING_METERS) {
            runs[r][2] = OPEN;
        }
    }
    const merged = [];
    for (const run of runs) {
        const last = merged[merged.length - 1];
        if (last && last[2] === run[2]) {
            last[1] = run[1];
        } else {
            merged.push([...run]);
        }
    }
    for (let r = 0; r < merged.length; r++) {
        const [first, last, kind] = merged[r];
        const touchesTravelled = merged[r - 1]?.[2] === TRAVELLED || merged[r + 1]?.[2] === TRAVELLED;
        if (kind !== OPEN || first === last || (touchesTravelled && runLength(merged[r]) < MIN_OPEN_METERS)) {
            continue;
        }
        const line = [];
        for (let i = first; i <= last; i++) {
            if (i === first || i === last || isVertex[i]) {
                line.push(lons[i], lats[i]);
            }
        }
        out.push(Float64Array.from(line));
    }
}

// Douglas-Peucker in local metres: zoomed out, detail below a pixel is dropped before it goes to MapLibre.
function simplify(line, toleranceMeters) {
    const count = line.length / 2;
    if (count <= 2 || toleranceMeters <= 0) {
        return line;
    }
    const xScale = METERS_PER_DEGREE * Math.cos(line[1] * Math.PI / 180);
    const x = p => line[p * 2] * xScale;
    const y = p => line[p * 2 + 1] * METERS_PER_DEGREE;
    const keep = new Uint8Array(count);
    keep[0] = keep[count - 1] = 1;
    const toleranceSq = toleranceMeters * toleranceMeters;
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
    let kept = 0;
    for (let p = 0; p < count; p++) kept += keep[p];
    const result = new Float64Array(kept * 2);
    for (let p = 0, o = 0; p < count; p++) {
        if (keep[p]) {
            result[o++] = line[p * 2];
            result[o++] = line[p * 2 + 1];
        }
    }
    return result;
}

// ---- City bounds ----

// Even-odd point-in-polygon over all rings of all cities (they do not overlap), with the edges sorted into
// latitude bands so a test only looks at the few edges near the point.
function indexBounds(collection) {
    const box = { south: 90, west: 180, north: -90, east: -180 };
    const bands = new Map();
    cities = [];
    for (const feature of collection.features) {
        const geometry = feature.geometry;
        const polygons = geometry.type === "Polygon" ? [geometry.coordinates]
            : geometry.type === "MultiPolygon" ? geometry.coordinates
            : [];
        const cityBox = { south: 90, west: 180, north: -90, east: -180 };
        for (const ring of polygons.flat()) {
            for (let i = 0; i < ring.length; i++) {
                const [x1, y1] = ring[i];
                const [x2, y2] = ring[(i + 1) % ring.length];
                for (const b of [box, cityBox]) {
                    b.south = Math.min(b.south, y1);
                    b.north = Math.max(b.north, y1);
                    b.west = Math.min(b.west, x1);
                    b.east = Math.max(b.east, x1);
                }
                const from = Math.floor(Math.min(y1, y2) / BOUNDS_BAND_DEGREES);
                const to = Math.floor(Math.max(y1, y2) / BOUNDS_BAND_DEGREES);
                for (let band = from; band <= to; band++) {
                    if (!bands.has(band)) {
                        bands.set(band, []);
                    }
                    bands.get(band).push([x1, y1, x2, y2]);
                }
            }
        }
        if (cityBox.south <= cityBox.north) {
            cities.push({ box: cityBox, polygons });
        }
    }
    return { box, bands };
}

function insideBounds(lon, lat) {
    const { box, bands } = boundsIndex;
    if (lat < box.south || lat > box.north || lon < box.west || lon > box.east) {
        return false;
    }
    let inside = false;
    for (const [x1, y1, x2, y2] of bands.get(Math.floor(lat / BOUNDS_BAND_DEGREES)) ?? []) {
        if ((y1 > lat) !== (y2 > lat) && lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1)) {
            inside = !inside;
        }
    }
    return inside;
}
