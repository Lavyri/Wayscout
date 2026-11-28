// Thin IndexedDB wrapper. All logic lives in C# (IndexedDbActivityRepository).
const DB_NAME = "wayscout";
const DB_VERSION = 1;
const STORE = "activities";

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

export const getAll = () => inTransaction("readonly", store => store.getAll());

export const putMany = items => inTransaction("readwrite", store => { items.forEach(item => store.put(item)); });

export const clear = () => inTransaction("readwrite", store => store.clear());
