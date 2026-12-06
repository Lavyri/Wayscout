// "Open ways" / "Open roads" worker: finds the streets and ways inside the selected city's bounds that none of the
// drawn activities used, counts their length and plans round trips over them. Two modes:
//   "ways"  - every street and path open to pedestrians or bikes (footways, park and forest paths, tracks, ...)
//   "roads" - only real streets (no paths, tracks or service roads) that bikes may use; a cycle track ridden along
//             a street still counts for the street
// Only the selected city is loaded.
// Streets come from the same OpenFreeMap vector tiles as the base map, always at zoom 14 (the most detailed level,
// the only one with all footways and cycleways), whatever the map's zoom, so the detail stays when zoomed out.
// Runs in a worker: loading and decoding hundreds of tiles would otherwise freeze the page.
//
// The page keeps one GeoJSON feature per tile in MapLibre and applies the changes this worker sends, so
// only new or changed tiles are copied (re-sending everything froze the page for >1 s with all of Berlin).
//
// Messages in:  { type: "init", tileUrl, bounds }  tile URL template ({z}/{x}/{y}) and the city-bounds GeoJSON
//               { type: "cover", coordinates: Float64Array [lon, lat, ...], lineLengths: Uint32Array }  heat lines
//               { type: "settings", mode: "ways" | "roads", city }  what counts, and the one city to load
//               { type: "view", seq, south, west, north, east, tolerance }  map view; tolerance in metres
//               { type: "route", seq, city, lon, lat, meters }  plan a round trip in the city, from lon/lat if
//                 that lies in the city (else from the city centre)
//               { type: "cityStats", seq, city }  count the open and all km of the whole city (city null: stop)
// Messages out: { type: "progress", seq, done, total, failed }  for the view
//               { type: "cityStats", seq, done, total, failed, openMeters, totalMeters }  while counting the city
//               { type: "tooMany", seq, total }  view needs more than MAX_TILES tiles
//               { type: "tiles", remove: id[], add: [{ id, coordinates, lineLengths }] }
//                 changes to the shown tiles (always applied, in order, whatever the seq)
//               { type: "routeProgress", seq, text }
//               { type: "route", seq, coordinates: Float64Array, lengthMeters, openMeters, fromCentre }
//               { type: "routeError", seq, message }
import { decodeLayer } from "./mvt.js";

const TILE_ZOOM = 14;
// Whole Berlin is ~500 tiles. Above this (e.g. all of Germany in view) nothing is loaded: the lines would be
// invisible anyway and it would mean hundreds of MB.
const MAX_TILES = 1500;
const PARALLEL_REQUESTS = 6;
const TILE_CACHE_SIZE = 3000;
// Finished tiles are sent in batches at most this often.
const SEND_INTERVAL_MS = 250;

// ---- Which ways count ----
// OpenMapTiles classes: "minor" = residential, unclassified, living streets; "service" = alleys and other service
// roads; "path" = footways, cycleways, paths, pedestrian zones, steps. Never: motorways, railways, ferries,
// construction sites, railway platforms, indoor corridors.
const WAY_CLASSES = new Set(["trunk", "primary", "secondary", "tertiary", "minor", "service", "track", "path"]);
const SKIPPED_SUBCLASSES = new Set(["platform", "corridor"]);
// Driveways and parking aisles lead onto private ground or through car parks: nothing to explore.
const SKIPPED_SERVICES = new Set(["driveway", "parking_aisle"]);
// Access values (OSM access / foot / bicycle tags; the tiles keep access only when it is "no").
const ALLOWED = new Set(["yes", "designated", "permissive", "destination", "dismount"]);
const DENIED = new Set(["no", "private"]);
// Streets, the ways a footway or cycleway can run alongside.
const STREET_CLASSES = new Set(["trunk", "primary", "secondary", "tertiary", "minor"]);
// Ways that, running alongside a street, are its sidewalk or cycle track (mapped as separate ways in OSM).
const SIDEPATH_SUBCLASSES = new Set(["footway", "cycleway", "path", "bridleway"]);
const STREET = 0, SIDEPATH_CANDIDATE = 1, OTHER = 2;

// A footway/cycleway point is part of a sidepath when a street runs within SIDEPATH_METERS in about the same
// direction. Such stretches are not counted: the street stands for them, and riding the cycle track counts
// for the street. Short pieces near streets that remain (crossings, links at junctions) go too.
const SIDEPATH_METERS = 22;
const SIDEPATH_ANGLE = 25 * Math.PI / 180;
const SIDEPATH_STUB_METERS = 40;
const STREET_GRID_METERS = 25;

// ---- Coverage ----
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

// ---- Route planning ----
// Tiles within this share of the wanted length around the start are loaded (a round trip of length L rarely
// gets further than L/3 from its start).
const ROUTE_RADIUS_FACTOR = 0.33;
const MAX_ROUTE_TILES = 1200;
// Open metres cost this much less than travelled ones, so the route prefers open streets.
const OPEN_DISCOUNT = 0.75;
// Ways already used by the route cost this many times more, so it avoids going back the same way.
const REUSE_PENALTY = 5;
// Round trip: start -> A -> B -> start, a triangle tried in this many directions.
const ROUTE_HEADINGS = 10;
const ROUTE_LENGTH_STEPS = 3;
const ROUTE_LENGTH_TOLERANCE = 0.06;
// Tile clipping leaves the same way's ends on either side of a tile border; ends this close are joined.
const BORDER_JOIN_METERS = 3;

let tileUrl = null;
let cities = []; // [{ name, box, polygons, bands, centre }]
let mode = "ways"; // "ways" or "roads"
let selectedCity = null; // the only city shown
let cover = new Set();
let coverVersion = 0;
// "x/y" -> Promise<way[]>, way = { coords: Float64Array [lon, lat, ...], kind, tunnel, road }
// (road: a street bikes may use, the only ways counted in "roads" mode)
const tiles = new Map();
const openByTile = new Map(); // "x/y" -> analysis (see analyseTile), for the current cover, mode and city
// "x/y" -> { stamp, hasFeature }: what the page shows for the tile (stamp = cover version + tolerance).
const shown = new Map();
let current = null; // the view being worked on
let batch = { remove: [], add: [] };
let sendTimer = null;
let routeSeq = 0;
let cityJob = null; // the city being counted: { seq, city, done, failed, openMeters, totalMeters }

self.onmessage = ({ data }) => {
    if (data.type === "init") {
        tileUrl = data.tileUrl;
        indexBounds(data.bounds);
    } else if (data.type === "cover") {
        cover = buildCover(data.coordinates, data.lineLengths);
        coverVersion++;
        if (current) {
            startView(current.view);
        }
        if (cityJob) {
            startCityStats(cityJob.seq, cityJob.city.name); // counts change with the activities shown
        }
    } else if (data.type === "settings") {
        mode = data.mode === "roads" ? "roads" : "ways";
        selectedCity = cities.find(c => c.name === data.city) ?? null;
        if (current) {
            startView(current.view); // the stamp changed: every tile is redone, other cities' tiles removed
        }
        if (cityJob) {
            startCityStats(cityJob.seq, cityJob.city.name);
        }
    } else if (data.type === "cityStats") {
        startCityStats(data.seq, data.city);
    } else if (data.type === "view") {
        startView(data);
    } else if (data.type === "route-cancel") {
        routeSeq = 0; // the planning in progress stops at its next step
    } else if (data.type === "route") {
        routeSeq = data.seq;
        planRoute(data).catch(error => {
            if (routeSeq === data.seq) {
                self.postMessage({ type: "routeError", seq: data.seq, message: error.message ?? String(error) });
            }
        });
    }
};

const tileId = key => {
    const [x, y] = key.split("/").map(Number);
    return x * 65536 + y;
};

// Tolerances are rounded to powers of two, so a small zoom change does not resend every tile.
const toleranceStep = tolerance => tolerance > 0 ? 2 ** Math.round(Math.log2(tolerance)) : 0;

function startView(view) {
    const city = selectedCity;
    const keys = city ? tilesIn(view, [city]) : [];
    const tolerance = toleranceStep(view.tolerance);
    const stamp = `${coverVersion}:${tolerance}:${mode}:${city?.name}`;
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
            let analysis = null;
            try {
                analysis = analyseTile(key, await loadTile(key), city);
            } catch {
                job.failed++;
            }
            if (current !== job) {
                return;
            }
            job.done++;
            if (analysis) {
                addToBatch(key, analysis, job);
            }
            progress();
        }
    };
    for (let i = 0; i < PARALLEL_REQUESTS; i++) {
        worker();
    }
}

// Open and total km of a whole city, whatever is in view: loads every tile of the city (Berlin ~480 tiles,
// tens of MB on first use; shared with the view and routes), nearest to the city's middle first.
function startCityStats(seq, cityName) {
    const city = cities.find(c => c.name === cityName);
    if (!city) {
        cityJob = null;
        return;
    }
    const [lon, lat] = city.centre;
    const keys = tilesIn({ ...city.box }, [city]);
    const n = 2 ** TILE_ZOOM, cx = tileX(lon, n), cy = tileY(lat, n);
    const distance = key => {
        const [x, y] = key.split("/").map(Number);
        return (x - cx) ** 2 + (y - cy) ** 2;
    };
    keys.sort((a, b) => distance(a) - distance(b));
    const job = { seq, city, done: 0, failed: 0, openMeters: 0, totalMeters: 0 };
    cityJob = job;
    const progress = () => self.postMessage({
        type: "cityStats", seq, done: job.done, total: keys.length, failed: job.failed,
        openMeters: job.openMeters, totalMeters: job.totalMeters,
    });
    progress();

    let next = 0, lastSent = 0;
    const worker = async () => {
        while (cityJob === job && next < keys.length) {
            const key = keys[next++];
            let analysis = null;
            try {
                analysis = analyseTile(key, await loadTile(key), city);
            } catch {
                job.failed++;
            }
            if (cityJob !== job) {
                return;
            }
            job.done++;
            if (analysis) {
                job.openMeters += analysis.openMeters;
                job.totalMeters += analysis.totalMeters;
            }
            if (job.done === keys.length || performance.now() - lastSent > SEND_INTERVAL_MS) {
                lastSent = performance.now();
                progress();
            }
        }
    };
    for (let i = 0; i < PARALLEL_REQUESTS; i++) {
        worker();
    }
}

// The tile's open stretches, simplified for the zoom, as one feature (replacing the one shown, if any).
function addToBatch(key, analysis, job) {
    const lines = [];
    let total = 0;
    for (const line of analysis.lines) {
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

function tileBox(key) {
    const [x, y] = key.split("/").map(Number);
    const n = 2 ** TILE_ZOOM;
    return { west: tileLon(x, n), east: tileLon(x + 1, n), north: tileLat(y, n), south: tileLat(y + 1, n) };
}

// Zoom-14 tiles in the area that overlap one of the cities, nearest to the area's centre first.
function tilesIn({ south, west, north, east }, cityList) {
    const n = 2 ** TILE_ZOOM;
    const keys = new Set();
    for (const city of cityList) {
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
            if (insideCity(city, w + (e - w) * i / 2, s + (north - s) * j / 2)) {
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
    for (const { properties, lines } of layer.features) {
        const kind = wayKind(properties);
        if (kind < 0) {
            continue;
        }
        // Tunnels are not drawn on the base map and not counted, but the route may go through them (underpasses).
        const tunnel = properties.brunnel === "tunnel";
        const road = kind === STREET && cycleable(properties);
        for (const line of lines) {
            const coords = new Float64Array(line.length);
            for (let i = 0; i < line.length; i += 2) {
                coords[i] = tileLon(x + line[i] / layer.extent, n);
                coords[i + 1] = tileLat(y + line[i + 1] / layer.extent, n);
            }
            ways.push({ coords, kind, tunnel, road });
        }
    }
    return ways;
}

const flag = value => value === 1 || value === true;

// STREET, SIDEPATH_CANDIDATE or OTHER; -1 for ways that do not count (wrong class, or closed to people on foot
// and on bikes).
function wayKind(p) {
    if (!WAY_CLASSES.has(p.class) || SKIPPED_SUBCLASSES.has(p.subclass) || SKIPPED_SERVICES.has(p.service)
        || flag(p.indoor) || flag(p.ramp) || flag(p.expressway)) {
        return -1; // ramps and expressways (Kraftfahrstraßen) are closed to bikes and pedestrians
    }
    const footOrBikeAllowed = ALLOWED.has(p.foot) || ALLOWED.has(p.bicycle);
    if (DENIED.has(p.access) ? !footOrBikeAllowed : DENIED.has(p.foot) && DENIED.has(p.bicycle)) {
        return -1;
    }
    if (p.subclass === "bridleway" && !footOrBikeAllowed) {
        return -1; // for horses only
    }
    return STREET_CLASSES.has(p.class) ? STREET
        : p.class === "path" && SIDEPATH_SUBCLASSES.has(p.subclass) ? SIDEPATH_CANDIDATE
        : OTHER;
}

// "Roads" mode: a street (trunk to residential, living street; never service roads, tracks or paths, which is
// where park, forest and cemetery ways are) that bikes may use.
function cycleable(p) {
    return !DENIED.has(p.bicycle) && (!DENIED.has(p.access) || ALLOWED.has(p.bicycle));
}

// Whether the way is counted (drawn, measured, used by routes) in the current mode.
const counts = way => mode !== "roads" || way.road;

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

// Travelled: a track passed nearby, or (extra) a track ran along this street's sidepath.
function isTravelled(lon, lat, extra) {
    const x = cellX(lon), y = cellY(lat);
    for (const [dx, dy] of NEIGHBOUR_OFFSETS) {
        const key = cellKey(x + dx, y + dy);
        if (cover.has(key) || extra?.has(key)) {
            return true;
        }
    }
    return false;
}

const OUTSIDE = 0, TRAVELLED = 1, OPEN = 2;

// Open stretches and lengths of one tile inside `city`, for the current cover and mode:
// { coverVersion, mode, city, lines: Float64Array[] (open stretches, unsimplified), openMeters, totalMeters
//   (counted ways, only the part on the tile itself), segmentOpen: (Float32Array | null)[] per way: open share of
//   each segment, null for ways not counted }
function analyseTile(key, ways, city) {
    const cached = openByTile.get(key);
    if (cached?.coverVersion === coverVersion && cached.mode === mode && cached.city === city) {
        return cached;
    }
    const box = tileBox(key);
    const projection = localProjection(box);
    const streets = streetIndex(ways, projection);
    // Sidepath candidates are sampled even when not counted ("roads"): riding one still covers its street.
    const samples = ways.map(way => way.tunnel || !(counts(way) || way.kind === SIDEPATH_CANDIDATE)
        ? null
        : sampleWay(way.coords));
    // Sidepaths first: where a track ran along one, its street gets that cover too.
    const extra = new Set();
    const skipped = ways.map((way, i) => way.kind === SIDEPATH_CANDIDATE && samples[i]
        ? sidepathMask(samples[i], way.coords, streets, projection, extra)
        : null);

    const analysis = { coverVersion, mode, city, lines: [], openMeters: 0, totalMeters: 0, segmentOpen: [] };
    ways.forEach((way, i) => {
        analysis.segmentOpen.push(samples[i] && counts(way)
            ? addOpenStretches(samples[i], skipped[i], extra, box, city, analysis, way.coords.length / 2 - 1)
            : null);
    });
    openByTile.set(key, analysis);
    return analysis;
}

// Points every SAMPLE_METERS along the way, plus its vertices.
function sampleWay(coords) {
    const s = { lons: [coords[0]], lats: [coords[1]], distance: [0], isVertex: [true], segment: [0] };
    let total = 0;
    for (let i = 2; i < coords.length; i += 2) {
        const lon0 = coords[i - 2], lat0 = coords[i - 1], lon = coords[i], lat = coords[i + 1];
        const length = meters(lon0, lat0, lon, lat);
        const steps = Math.min(MAX_SAMPLES_PER_PIECE, Math.max(1, Math.ceil(length / SAMPLE_METERS)));
        for (let k = 1; k <= steps; k++) {
            const t = k / steps;
            s.lons.push(lon0 + (lon - lon0) * t);
            s.lats.push(lat0 + (lat - lat0) * t);
            s.distance.push(total + length * t);
            s.isVertex.push(k === steps);
            s.segment.push(i / 2 - 1);
        }
        total += length;
    }
    return s;
}

// Flat metres around the tile's south-west corner.
function localProjection(box) {
    const xScale = METERS_PER_DEGREE * Math.cos((box.south + box.north) / 2 * Math.PI / 180);
    return {
        x: lon => (lon - box.west) * xScale,
        y: lat => (lat - box.south) * METERS_PER_DEGREE,
        lon: x => box.west + x / xScale,
        lat: y => box.south + y / METERS_PER_DEGREE,
    };
}

// Street segments of the tile (not tunnels) in a grid, to find the streets near a point.
function streetIndex(ways, projection) {
    const segments = []; // [x1, y1, x2, y2, angle 0..π]
    const grid = new Map();
    const gridKey = (cx, cy) => (cx + 1000) * 4096 + (cy + 1000);
    for (const way of ways) {
        if (way.kind !== STREET || way.tunnel) {
            continue;
        }
        const c = way.coords;
        for (let i = 2; i < c.length; i += 2) {
            const x1 = projection.x(c[i - 2]), y1 = projection.y(c[i - 1]);
            const x2 = projection.x(c[i]), y2 = projection.y(c[i + 1]);
            const index = segments.length;
            segments.push([x1, y1, x2, y2, lineAngle(x2 - x1, y2 - y1)]);
            for (let cx = Math.floor(Math.min(x1, x2) / STREET_GRID_METERS);
                cx <= Math.floor(Math.max(x1, x2) / STREET_GRID_METERS); cx++) {
                for (let cy = Math.floor(Math.min(y1, y2) / STREET_GRID_METERS);
                    cy <= Math.floor(Math.max(y1, y2) / STREET_GRID_METERS); cy++) {
                    const key = gridKey(cx, cy);
                    if (!grid.has(key)) {
                        grid.set(key, []);
                    }
                    grid.get(key).push(index);
                }
            }
        }
    }

    // Nearest street segment within SIDEPATH_METERS running in about the same direction as `angle` (with the
    // nearest point on it), and whether any street segment is that close.
    function match(px, py, angle) {
        let near = false, best = null, bestSq = SIDEPATH_METERS * SIDEPATH_METERS;
        const r = SIDEPATH_METERS;
        const seen = new Set();
        for (let cx = Math.floor((px - r) / STREET_GRID_METERS); cx <= Math.floor((px + r) / STREET_GRID_METERS); cx++) {
            for (let cy = Math.floor((py - r) / STREET_GRID_METERS); cy <= Math.floor((py + r) / STREET_GRID_METERS); cy++) {
                for (const index of grid.get(gridKey(cx, cy)) ?? []) {
                    if (seen.has(index)) {
                        continue;
                    }
                    seen.add(index);
                    const [x1, y1, x2, y2, segmentAngle] = segments[index];
                    const dx = x2 - x1, dy = y2 - y1;
                    const lengthSq = dx * dx + dy * dy;
                    const t = lengthSq > 0 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lengthSq)) : 0;
                    const qx = x1 + t * dx, qy = y1 + t * dy;
                    const distSq = (px - qx) ** 2 + (py - qy) ** 2;
                    if (distSq > SIDEPATH_METERS * SIDEPATH_METERS) {
                        continue;
                    }
                    near = true;
                    let difference = Math.abs(angle - segmentAngle);
                    difference = Math.min(difference, Math.PI - difference);
                    if (difference <= SIDEPATH_ANGLE && distSq <= bestSq) {
                        bestSq = distSq;
                        best = [qx, qy];
                    }
                }
            }
        }
        return { near, best };
    }

    return { match };
}

// Direction of a line, ignoring which way it runs: 0..π.
function lineAngle(dx, dy) {
    const angle = Math.atan2(dy, dx);
    return angle < 0 ? angle + Math.PI : angle >= Math.PI ? angle - Math.PI : angle;
}

// 1 for the samples of a footway/cycleway that are a street's sidepath (or a short piece near streets left
// between them). Travelled sidepath samples add their street point to `extra`.
function sidepathMask(s, coords, streets, projection, extra) {
    const count = s.lons.length;
    const mask = new Uint8Array(count);
    const near = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
        const segment = s.segment[i] * 2;
        const angle = lineAngle(projection.x(coords[segment + 2]) - projection.x(coords[segment]),
            projection.y(coords[segment + 3]) - projection.y(coords[segment + 1]));
        const hit = streets.match(projection.x(s.lons[i]), projection.y(s.lats[i]), angle);
        near[i] = hit.near ? 1 : 0;
        if (hit.best) {
            mask[i] = 1;
            if (isTravelled(s.lons[i], s.lats[i], null)) {
                const lon = projection.lon(hit.best[0]), lat = projection.lat(hit.best[1]);
                extra.add(cellKey(cellX(lon), cellY(lat)));
            }
        }
    }
    // Short pieces close to streets that are not sidepaths themselves: crossings, links at junctions.
    for (let first = 0; first < count;) {
        if (mask[first]) {
            first++;
            continue;
        }
        let last = first;
        while (last + 1 < count && !mask[last + 1]) {
            last++;
        }
        let allNear = true;
        for (let i = first; i <= last && allNear; i++) {
            allNear = near[i] === 1;
        }
        if (allNear && s.distance[last] - s.distance[first] < SIDEPATH_STUB_METERS) {
            mask.fill(1, first, last + 1);
        }
        first = last + 1;
    }
    return mask;
}

// Classifies the samples, adds the open stretches to analysis.lines (only the way's own vertices plus the
// stretch ends: the samples in between lie on straight pieces) and the lengths on the tile to the totals.
// Returns the open share of each of the way's segments.
function addOpenStretches(s, skipped, extra, box, city, analysis, segmentCount) {
    const count = s.lons.length;
    const state = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
        state[i] = skipped?.[i] || !insideCity(city, s.lons[i], s.lats[i]) ? OUTSIDE
            : isTravelled(s.lons[i], s.lats[i], extra) ? TRAVELLED
            : OPEN;
    }

    // Runs of equal state: [first, last, state].
    const runs = [];
    for (let i = 0; i < count; i++) {
        if (i > 0 && state[i] === state[i - 1]) {
            runs[runs.length - 1][1] = i;
        } else {
            runs.push([i, i, state[i]]);
        }
    }
    const runLength = run => s.distance[run[1]] - s.distance[run[0]] + SAMPLE_METERS;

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
    const drawn = new Uint8Array(count);
    for (let r = 0; r < merged.length; r++) {
        const [first, last, kind] = merged[r];
        const touchesTravelled = merged[r - 1]?.[2] === TRAVELLED || merged[r + 1]?.[2] === TRAVELLED;
        if (kind !== OPEN || first === last || (touchesTravelled && runLength(merged[r]) < MIN_OPEN_METERS)) {
            continue;
        }
        drawn.fill(1, first, last + 1);
        const line = [];
        for (let i = first; i <= last; i++) {
            if (i === first || i === last || s.isVertex[i]) {
                line.push(s.lons[i], s.lats[i]);
            }
        }
        analysis.lines.push(Float64Array.from(line));
    }

    // Lengths: only on the tile itself (tiles overlap a little), and open shares per segment.
    const segmentOpen = new Float32Array(Math.max(0, segmentCount));
    const segmentSamples = new Uint16Array(Math.max(0, segmentCount));
    for (let i = 1; i < count; i++) {
        const segment = s.segment[i];
        segmentSamples[segment]++;
        if (drawn[i]) {
            segmentOpen[segment]++;
        }
        const lon = s.lons[i], lat = s.lats[i];
        if (lon < box.west || lon >= box.east || lat <= box.south || lat > box.north) {
            continue;
        }
        const step = s.distance[i] - s.distance[i - 1];
        if (state[i] !== OUTSIDE && state[i - 1] !== OUTSIDE) {
            analysis.totalMeters += step;
        }
        if (drawn[i] && drawn[i - 1]) {
            analysis.openMeters += step;
        }
    }
    for (let k = 0; k < segmentOpen.length; k++) {
        segmentOpen[k] = segmentSamples[k] > 0 ? segmentOpen[k] / segmentSamples[k] : 0;
    }
    return segmentOpen;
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

// Per city: even-odd point-in-polygon over all its rings, with the edges sorted into latitude bands so a test
// only looks at the few edges near the point. The cities do not overlap.
function indexBounds(collection) {
    cities = [];
    for (const feature of collection.features) {
        const geometry = feature.geometry;
        const polygons = geometry.type === "Polygon" ? [geometry.coordinates]
            : geometry.type === "MultiPolygon" ? geometry.coordinates
            : [];
        const box = { south: 90, west: 180, north: -90, east: -180 };
        const bands = new Map();
        for (const ring of polygons.flat()) {
            for (let i = 0; i < ring.length; i++) {
                const [x1, y1] = ring[i];
                const [x2, y2] = ring[(i + 1) % ring.length];
                box.south = Math.min(box.south, y1);
                box.north = Math.max(box.north, y1);
                box.west = Math.min(box.west, x1);
                box.east = Math.max(box.east, x1);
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
        if (box.south <= box.north) {
            cities.push({ name: feature.properties?.name, box, polygons, bands, centre: mainCentre(polygons) });
        }
    }
}

// Centre of the box of the city's largest polygon (Hamburg's border also takes in islands far out at sea).
function mainCentre(polygons) {
    let best = null, bestArea = -1;
    for (const polygon of polygons) {
        const ring = polygon[0] ?? [];
        const lons = ring.map(p => p[0]), lats = ring.map(p => p[1]);
        const area = (Math.max(...lons) - Math.min(...lons)) * (Math.max(...lats) - Math.min(...lats));
        if (area > bestArea) {
            bestArea = area;
            best = [(Math.max(...lons) + Math.min(...lons)) / 2, (Math.max(...lats) + Math.min(...lats)) / 2];
        }
    }
    return best;
}

function insideCity(city, lon, lat) {
    const { box, bands } = city;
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

// ---- Route planning ----
// A round trip of about the wanted length inside one city that takes in as many open metres as it can.
// Graph: every counted way of the city in the current mode (travelled or not; in "ways" mode sidepaths too;
// underpasses in both). A route is a triangle
// start -> A -> B -> start, each leg the cheapest path where open metres cost less and metres already on the
// route cost more. Tried in several directions, each scaled until its length fits; the one with the most open
// metres wins. Directions start at a random angle, so asking again gives another route.

async function planRoute({ seq, city: cityName, lon, lat, meters: wanted }) {
    const city = cities.find(c => c.name === cityName);
    if (!city) {
        throw new Error(`Unknown city: ${cityName}`);
    }
    const fromCentre = !insideCity(city, lon, lat);
    const [startLon, startLat] = fromCentre ? city.centre : [lon, lat];
    const radius = wanted * ROUTE_RADIUS_FACTOR;
    const dLat = radius / METERS_PER_DEGREE;
    const dLon = radius / (METERS_PER_DEGREE * Math.cos(startLat * Math.PI / 180));
    const keys = tilesIn({ south: startLat - dLat, north: startLat + dLat, west: startLon - dLon, east: startLon + dLon }, [city]);
    if (keys.length === 0) {
        throw new Error("No streets of the city near the start.");
    }
    if (keys.length > MAX_ROUTE_TILES) {
        throw new Error("The route is too long for the street data that can be loaded; choose a shorter one.");
    }
    const stillWanted = () => routeSeq === seq;
    const progress = text => self.postMessage({ type: "routeProgress", seq, text });

    // Load and analyse the tiles (shared with the view, so tiles already shown are not loaded again).
    const loaded = [];
    let next = 0, done = 0;
    const loader = async () => {
        while (next < keys.length && stillWanted()) {
            const key = keys[next++];
            const ways = await loadTile(key);
            loaded.push({ key, ways, analysis: analyseTile(key, ways, city) });
            done++;
            if (done % 10 === 0) {
                progress(`Loading streets ${done}/${keys.length}`);
            }
        }
    };
    await Promise.all(Array.from({ length: PARALLEL_REQUESTS }, loader));
    if (!stillWanted()) {
        return;
    }

    progress("Planning route…");
    await pause();
    const graph = buildGraph(loaded, city, startLat);
    if (graph.nodeCount === 0) {
        throw new Error("No streets of the city near the start.");
    }
    const start = graph.nearest(startLon, startLat, Infinity);
    const penalty = new Float32Array(graph.edgeCount);
    const offset = Math.random() * 2 * Math.PI;
    let side = wanted / 3 / 1.3;
    const candidates = [];
    for (let h = 0; h < ROUTE_HEADINGS; h++) {
        const heading = offset + h * 2 * Math.PI / ROUTE_HEADINGS;
        let best = null;
        for (let step = 0; step < ROUTE_LENGTH_STEPS; step++) {
            const route = tryTriangle(graph, start, heading, side, penalty);
            if (!route) {
                break;
            }
            if (!best || Math.abs(route.length - wanted) < Math.abs(best.length - wanted)) {
                best = route;
            }
            const ratio = wanted / route.length;
            if (Math.abs(ratio - 1) < ROUTE_LENGTH_TOLERANCE) {
                break;
            }
            side *= Math.max(0.5, Math.min(2, ratio)); // also the first guess for the next direction
        }
        if (best) {
            candidates.push(best);
        }
        progress(`Planning route… ${Math.round((h + 1) / ROUTE_HEADINGS * 100)}%`);
        await pause();
        if (!stillWanted()) {
            return;
        }
    }
    if (candidates.length === 0) {
        throw new Error("Could not find a round trip from here; try another start or length.");
    }
    // Most open metres among the routes close to the wanted length; otherwise the closest length.
    const fitting = candidates.filter(r => Math.abs(r.length / wanted - 1) <= ROUTE_LENGTH_TOLERANCE * 2);
    const chosen = fitting.length > 0
        ? fitting.reduce((a, b) => b.open > a.open ? b : a)
        : candidates.reduce((a, b) => Math.abs(b.length - wanted) < Math.abs(a.length - wanted) ? b : a);

    const coordinates = new Float64Array(chosen.nodes.length * 2);
    chosen.nodes.forEach((node, i) => {
        coordinates[i * 2] = graph.lon[node];
        coordinates[i * 2 + 1] = graph.lat[node];
    });
    self.postMessage({
        type: "route", seq, coordinates, lengthMeters: chosen.length, openMeters: chosen.open, fromCentre,
    }, [coordinates.buffer]);
}

const pause = () => new Promise(resolve => setTimeout(resolve, 0));

function tryTriangle(graph, start, heading, side, penalty) {
    const corner = angle => graph.nearestXY(graph.x[start] + side * Math.cos(angle),
        graph.y[start] + side * Math.sin(angle), side * 0.5);
    const a = corner(heading), b = corner(heading + Math.PI / 3);
    if (a < 0 || b < 0 || a === start || b === start || a === b) {
        return null;
    }
    penalty.fill(1);
    const nodes = [start];
    const used = new Set();
    let length = 0;
    for (const [from, to] of [[start, a], [a, b], [b, start]]) {
        const edges = graph.cheapestPath(from, to, penalty);
        if (!edges) {
            return null;
        }
        let node = from;
        for (const edge of edges) {
            penalty[edge] *= REUSE_PENALTY;
            used.add(edge);
            length += graph.length[edge];
            node = graph.from[edge] === node ? graph.to[edge] : graph.from[edge];
            nodes.push(node);
        }
    }
    let open = 0;
    for (const edge of used) {
        open += graph.length[edge] * graph.open[edge];
    }
    return { nodes, length, open };
}

// Street graph of the city from the loaded tiles. Each tile contributes its ways clipped to the tile itself
// (tiles overlap), only pieces inside the city; the clipped ends on either side of a tile border are joined.
function buildGraph(loaded, city, originLat) {
    const ids = new Map();
    const lon = [], lat = [], tileOf = [], border = [];
    const from = [], to = [], length = [], open = [];
    // Grid of about 0.4 x 0.6 m: the same vertex seen from two tiles (same pixel grid at zoom 14) lands in one.
    const node = (x, y, tile, onBorder) => {
        const key = Math.round((x + 180) * 2e5) * 4e7 + Math.round((y + 90) * 2e5);
        let id = ids.get(key);
        if (id === undefined) {
            id = lon.length;
            ids.set(key, id);
            lon.push(x);
            lat.push(y);
            tileOf.push(tile);
            if (onBorder) {
                border.push(id);
            }
        }
        return id;
    };

    loaded.forEach(({ key, ways, analysis }, tile) => {
        const box = tileBox(key);
        ways.forEach((way, w) => {
            if (!counts(way)) {
                return; // "roads": the route keeps to cycleable streets
            }
            const c = way.coords;
            const segmentOpen = analysis.segmentOpen[w];
            for (let i = 2; i < c.length; i += 2) {
                const piece = clip(c[i - 2], c[i - 1], c[i], c[i + 1], box);
                if (!piece) {
                    continue;
                }
                const [x1, y1, x2, y2, clippedStart, clippedEnd] = piece;
                const pieceLength = meters(x1, y1, x2, y2);
                if (pieceLength < 0.01 || !insideCity(city, (x1 + x2) / 2, (y1 + y2) / 2)) {
                    continue;
                }
                from.push(node(x1, y1, tile, clippedStart));
                to.push(node(x2, y2, tile, clippedEnd));
                length.push(pieceLength);
                open.push(segmentOpen ? segmentOpen[i / 2 - 1] : 0);
            }
        });
    });

    // Join border ends of different tiles that lie within BORDER_JOIN_METERS.
    const parent = Int32Array.from(lon.keys());
    const root = n => {
        while (parent[n] !== n) {
            parent[n] = parent[parent[n]];
            n = parent[n];
        }
        return n;
    };
    const cell = BORDER_JOIN_METERS / COVER_CELL_METERS; // in cover cells
    const joinKey = n => cellKey(Math.floor(cellX(lon[n]) / cell), Math.floor(cellY(lat[n]) / cell));
    const byCell = new Map();
    for (const n of border) {
        const k = joinKey(n);
        if (!byCell.has(k)) {
            byCell.set(k, []);
        }
        byCell.get(k).push(n);
    }
    for (const n of border) {
        const cx = Math.floor(cellX(lon[n]) / cell), cy = Math.floor(cellY(lat[n]) / cell);
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                for (const m of byCell.get(cellKey(cx + dx, cy + dy)) ?? []) {
                    if (tileOf[m] !== tileOf[n] && meters(lon[n], lat[n], lon[m], lat[m]) <= BORDER_JOIN_METERS) {
                        parent[root(m)] = root(n);
                    }
                }
            }
        }
    }

    // Compact node ids, drop edges that became loops.
    const newId = new Int32Array(lon.length).fill(-1);
    const nodeLon = [], nodeLat = [];
    for (let n = 0; n < lon.length; n++) {
        const r = root(n);
        if (newId[r] < 0) {
            newId[r] = nodeLon.length;
            nodeLon.push(lon[r]);
            nodeLat.push(lat[r]);
        }
        newId[n] = newId[r];
    }
    const edgeFrom = [], edgeTo = [], edgeLength = [], edgeOpen = [];
    for (let e = 0; e < from.length; e++) {
        const a = newId[from[e]], b = newId[to[e]];
        if (a !== b) {
            edgeFrom.push(a);
            edgeTo.push(b);
            edgeLength.push(length[e]);
            edgeOpen.push(open[e]);
        }
    }
    return createGraph(Float64Array.from(nodeLon), Float64Array.from(nodeLat), Int32Array.from(edgeFrom),
        Int32Array.from(edgeTo), Float64Array.from(edgeLength), Float32Array.from(edgeOpen), originLat);
}

// The part of the segment inside the box, with flags for the ends that were cut; null if none.
function clip(x1, y1, x2, y2, box) {
    let t0 = 0, t1 = 1;
    const dx = x2 - x1, dy = y2 - y1;
    for (const [p, q] of [[-dx, x1 - box.west], [dx, box.east - x1], [-dy, y1 - box.south], [dy, box.north - y1]]) {
        if (p === 0) {
            if (q < 0) {
                return null;
            }
        } else {
            const t = q / p;
            if (p < 0) {
                t0 = Math.max(t0, t);
            } else {
                t1 = Math.min(t1, t);
            }
        }
    }
    if (t0 >= t1) {
        return null;
    }
    return [x1 + dx * t0, y1 + dy * t0, x1 + dx * t1, y1 + dy * t1, t0 > 0, t1 < 1];
}

function createGraph(lon, lat, from, to, length, open, originLat) {
    const nodeCount = lon.length, edgeCount = from.length;
    const xScale = METERS_PER_DEGREE * Math.cos(originLat * Math.PI / 180);
    const x = new Float64Array(nodeCount), y = new Float64Array(nodeCount);
    for (let n = 0; n < nodeCount; n++) {
        x[n] = lon[n] * xScale;
        y[n] = lat[n] * METERS_PER_DEGREE;
    }
    // Adjacency (both directions: on foot and by bike oneways hardly matter for exploring).
    const first = new Int32Array(nodeCount + 1);
    for (let e = 0; e < edgeCount; e++) {
        first[from[e] + 1]++;
        first[to[e] + 1]++;
    }
    for (let n = 0; n < nodeCount; n++) {
        first[n + 1] += first[n];
    }
    const fill = first.slice(0, nodeCount);
    const adjacent = new Int32Array(edgeCount * 2);
    for (let e = 0; e < edgeCount; e++) {
        adjacent[fill[from[e]]++] = e;
        adjacent[fill[to[e]]++] = e;
    }

    // Largest connected part: start and corners are only taken from it, so every leg can be found.
    const component = new Int32Array(nodeCount).fill(-1);
    let largest = -1, largestSize = 0;
    for (let s = 0, label = 0; s < nodeCount; s++) {
        if (component[s] >= 0) {
            continue;
        }
        const stack = [s];
        component[s] = label;
        let size = 0;
        while (stack.length > 0) {
            const n = stack.pop();
            size++;
            for (let k = first[n]; k < first[n + 1]; k++) {
                const e = adjacent[k];
                const m = from[e] === n ? to[e] : from[e];
                if (component[m] < 0) {
                    component[m] = label;
                    stack.push(m);
                }
            }
        }
        if (size > largestSize) {
            largestSize = size;
            largest = label;
        }
        label++;
    }

    // Grid of the largest part's nodes, for snapping points to the graph.
    const GRID = 200;
    const grid = new Map();
    const gridKey = (cx, cy) => (cx + 1e6) * 2e6 + (cy + 1e6);
    for (let n = 0; n < nodeCount; n++) {
        if (component[n] !== largest) {
            continue;
        }
        const k = gridKey(Math.floor(x[n] / GRID), Math.floor(y[n] / GRID));
        if (!grid.has(k)) {
            grid.set(k, []);
        }
        grid.get(k).push(n);
    }

    function nearestXY(px, py, maxMeters) {
        const cx = Math.floor(px / GRID), cy = Math.floor(py / GRID);
        let best = -1, bestSq = maxMeters * maxMeters;
        const maxRing = Number.isFinite(maxMeters) ? Math.ceil(maxMeters / GRID) + 1 : 1000;
        for (let ring = 0; ring <= maxRing; ring++) {
            for (let dx = -ring; dx <= ring; dx++) {
                for (let dy = -ring; dy <= ring; dy++) {
                    if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) {
                        continue;
                    }
                    for (const n of grid.get(gridKey(cx + dx, cy + dy)) ?? []) {
                        const distSq = (x[n] - px) ** 2 + (y[n] - py) ** 2;
                        if (distSq < bestSq) {
                            bestSq = distSq;
                            best = n;
                        }
                    }
                }
            }
            // Nodes in later rings are at least (ring * GRID) away.
            if (best >= 0 && (ring * GRID) ** 2 >= bestSq) {
                break;
            }
        }
        return best;
    }

    // A* over cost = length x (1 - OPEN_DISCOUNT x open share) x penalty; returns the edges in order, or null.
    const cost = new Float64Array(nodeCount);
    const via = new Int32Array(nodeCount);
    const visit = new Uint32Array(nodeCount);
    const closed = new Uint32Array(nodeCount);
    let round = 0;
    const minFactor = 1 - OPEN_DISCOUNT;
    function cheapestPath(source, target, penalty) {
        round++;
        const heap = new MinHeap();
        cost[source] = 0;
        via[source] = -1;
        visit[source] = round;
        const tx = x[target], ty = y[target];
        const estimate = n => Math.hypot(x[n] - tx, y[n] - ty) * minFactor;
        heap.push(estimate(source), source);
        while (heap.size > 0) {
            const n = heap.pop();
            if (closed[n] === round) {
                continue;
            }
            closed[n] = round;
            if (n === target) {
                const edges = [];
                for (let m = target; via[m] >= 0;) {
                    const e = via[m];
                    edges.push(e);
                    m = from[e] === m ? to[e] : from[e];
                }
                return edges.reverse();
            }
            for (let k = first[n]; k < first[n + 1]; k++) {
                const e = adjacent[k];
                const m = from[e] === n ? to[e] : from[e];
                if (closed[m] === round) {
                    continue;
                }
                const c = cost[n] + length[e] * (1 - OPEN_DISCOUNT * open[e]) * penalty[e];
                if (visit[m] !== round || c < cost[m]) {
                    visit[m] = round;
                    cost[m] = c;
                    via[m] = e;
                    heap.push(c + estimate(m), m);
                }
            }
        }
        return null;
    }

    return {
        nodeCount, edgeCount, lon, lat, x, y, from, to, length, open,
        nearestXY,
        nearest: (pointLon, pointLat, maxMeters) => nearestXY(pointLon * xScale, pointLat * METERS_PER_DEGREE, maxMeters),
        cheapestPath,
    };
}

class MinHeap {
    constructor() {
        this.keys = [];
        this.values = [];
    }

    get size() {
        return this.keys.length;
    }

    push(key, value) {
        const keys = this.keys, values = this.values;
        let i = keys.length;
        keys.push(key);
        values.push(value);
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (keys[parent] <= key) {
                break;
            }
            keys[i] = keys[parent];
            values[i] = values[parent];
            i = parent;
        }
        keys[i] = key;
        values[i] = value;
    }

    pop() {
        const keys = this.keys, values = this.values;
        const top = values[0];
        const lastKey = keys.pop(), lastValue = values.pop();
        const count = keys.length;
        if (count > 0) {
            let i = 0;
            for (;;) {
                let child = i * 2 + 1;
                if (child >= count) {
                    break;
                }
                if (child + 1 < count && keys[child + 1] < keys[child]) {
                    child++;
                }
                if (keys[child] >= lastKey) {
                    break;
                }
                keys[i] = keys[child];
                values[i] = values[child];
                i = child;
            }
            keys[i] = lastKey;
            values[i] = lastValue;
        }
        return top;
    }
}
