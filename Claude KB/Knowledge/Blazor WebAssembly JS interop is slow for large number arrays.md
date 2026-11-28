---
date: 2026-11-28
project: Wayscout
tags: [blazor, webassembly, js-interop, performance, indexeddb]
---

# Blazor WebAssembly JS interop is slow for large number arrays

## Finding
Passing ~1M coordinate pairs (2M doubles) through `IJSRuntime.InvokeAsync` as JSON number arrays took
**~10 s** (JS -> .NET, loading from IndexedDB) and **~9 s** (.NET -> JS, handing polylines to Leaflet) in a Release
build. Download size, map rendering and the actual computation were all much smaller costs.

## Why
Default interop serialises everything to JSON text: `JSON.stringify` on one side, System.Text.Json parsing on the
other, inside the WebAssembly interpreter. Millions of numbers make that dominant. Per-point allocations
(`SelectMany(p => new[] { lat, lon })`) made it worse.

## What works
- **`byte[]` / `Uint8Array` are transferred as binary**, also when nested inside objects (Blazor replaces them with
  references and sends the bytes separately). Encode coordinates as Int32 microdegrees (8 bytes/point, ~0.1 m).
- JS side: `new Int32Array(u8.buffer, u8.byteOffset, u8.byteLength >> 2)` - only if `byteOffset % 4 === 0`,
  otherwise copy with `u8.slice()` first (RangeError otherwise).
- When storing a received `Uint8Array` in IndexedDB, store `u8.slice()`: structured clone of a view copies the
  whole underlying buffer.
- Result in Wayscout: load 10.8 s -> 0.3 s, prepare/transfer 9 s -> well under 1 s.

## Also useful
- .NET blocks the page's only thread: pause between stages (`await Task.Delay(20)` after `StateHasChanged()`)
  so progress text and the base map can paint; for MapLibre, wait for the `idle` event (with a timeout) before
  heavy work.
- Measuring: temporary `Console.WriteLine` with `Stopwatch` (shows in the browser console) plus
  `performance.now()` logs in JS; a `PerformanceObserver({ type: "longtask" })` shows how long the page is blocked.

Used in [[Wayscout heatmap app]] (`Geo/CoordinateCodec.cs`, `wwwroot/js/activityStore.js`, `heatmapView.js`).
