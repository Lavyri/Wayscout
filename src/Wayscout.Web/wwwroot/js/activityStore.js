// Thin IndexedDB wrapper; mapping and validation of activities live in C# (IndexedDbActivityRepository).
// Records (format 2): { id, name, type, startTime, format: 2, coordinates: Uint8Array, segmentLengths: number[] }
// where coordinates are little-endian Int32 microdegrees (lat, lon, ...). Binary data crosses into .NET
// without JSON encoding, which is what makes loading fast.
const DB_NAME = "wayscout";
const DB_VERSION = 1;
const STORE = "activities";
const FORMAT = 2;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let dbPromise;

function openDb() {
    dbPromise ??= new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    return dbPromise;
}

async function inTransaction(mode, work) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = work(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request?.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}

export async function getAll() {
    const records = (await inTransaction("readonly", store => store.getAll())) ?? [];
    const legacy = [];
    const result = [];

    for (const record of records) {
        let current = record;
        if (record?.format !== FORMAT && Array.isArray(record?.segments)) {
            current = fromLegacy(record);
            legacy.push(current);
        }

        const clean = sanitize(current);
        if (clean) {
            result.push(clean);
        }
    }

    // One-time migration of records written by older versions (JSON number arrays).
    if (legacy.length > 0) {
        await putMany(legacy);
    }

    return result;
}

export const putMany = items => inTransaction("readwrite", store => {
    // slice() stores a compact copy, never a view into a larger buffer.
    items.forEach(item => store.put({ ...item, format: FORMAT, coordinates: item.coordinates.slice() }));
});

export async function clear() {
    await inTransaction("readwrite", store => store.clear());
    setLastImportedId(null);
}

// Id of the most recently imported activity (drawn in gold). A single small value, so localStorage instead of
// a second object store (which would need a database version upgrade).
const LAST_IMPORTED_KEY = "wayscout.lastImportedId";

export function getLastImportedId() {
    try {
        const id = localStorage.getItem(LAST_IMPORTED_KEY);
        return id && GUID.test(id) ? id : null;
    } catch {
        return null; // storage blocked
    }
}

export function setLastImportedId(id) {
    try {
        if (id) {
            localStorage.setItem(LAST_IMPORTED_KEY, id);
        } else {
            localStorage.removeItem(LAST_IMPORTED_KEY);
        }
    } catch {
        // storage blocked: the highlight just doesn't survive a reload
    }
}

// Stored data is untrusted (anything on this origin can write it): only well-typed values go to .NET,
// so one malformed record cannot break deserialisation of all the others.
function sanitize(record) {
    if (typeof record?.id !== "string" || !GUID.test(record.id) || !(record.coordinates instanceof Uint8Array)) {
        return null;
    }

    const lengths = Array.isArray(record.segmentLengths)
        ? record.segmentLengths.filter(n => Number.isInteger(n) && n >= 0)
        : [];
    const time = typeof record.startTime === "string" ? Date.parse(record.startTime) : NaN;

    return {
        id: record.id,
        name: typeof record.name === "string" ? record.name : "",
        type: typeof record.type === "string" ? record.type : "Other",
        startTime: Number.isFinite(time) ? new Date(time).toISOString() : null,
        coordinates: record.coordinates,
        segmentLengths: lengths,
    };
}

function fromLegacy(record) {
    const segments = record.segments.filter(Array.isArray);
    const ints = [];
    const lengths = [];

    for (const flat of segments) {
        let count = 0;
        for (let i = 0; i + 1 < flat.length; i += 2) {
            const [lat, lon] = [flat[i], flat[i + 1]];
            if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
                ints.push(Math.round(lat * 1e6), Math.round(lon * 1e6));
                count++;
            }
        }
        lengths.push(count);
    }

    const { segments: _, ...rest } = record;
    return { ...rest, format: FORMAT, coordinates: new Uint8Array(Int32Array.from(ints).buffer), segmentLengths: lengths };
}
