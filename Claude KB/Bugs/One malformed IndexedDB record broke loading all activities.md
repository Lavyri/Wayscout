---
date: 2026-11-28
project: Wayscout
tags: [blazor, js-interop, indexeddb, json, robustness, bug]
---

# One malformed IndexedDB record broke loading all activities

## Symptom
After writing a record with a `NaN` coordinate into IndexedDB, the app showed
`DeserializeUnableToConvertValue, System.Double Path: $[32].segments[0][6]` and no activity loaded at all.
The "Delete all data" button was only rendered when activities existed, so there was no in-app way out.

## Root cause
- JS interop serialises to JSON: `NaN`/`Infinity` become `null`, which a `double[]` cannot hold.
- `InvokeAsync<StoredActivity[]>` deserialises the whole array at once, so one bad record fails everything.
- Stored data is not trustworthy: dev tools, older app versions, or any page on the same origin can write to it.
  On GitHub Pages every project site of the account shares the `<user>.github.io` origin.

## Fix (current, since the binary storage format 2)
- **`activityStore.js` sanitises before anything reaches .NET** (`sanitize()`): id must be a GUID string,
  `coordinates` must be a `Uint8Array`, `segmentLengths` keeps only non-negative integers, `startTime` is re-emitted
  as canonical ISO (`new Date(Date.parse(s)).toISOString()`) or null, name/type fall back to ""/"Other".
  Records that fail are dropped, so `InvokeAsync<StoredActivity[]>` can deserialise the typed array directly.
- Coordinates are Int32 microdegrees, so NaN/Infinity cannot be stored at all; the one-time conversion of old
  JSON-array records (`fromLegacy()`) skips non-finite pairs.
- `CoordinateCodec.Decode` treats the bytes as untrusted: off-map points dropped (`GeoMath.IsOnMap`), lines with
  fewer than 2 points skipped, lengths that don't fit the data stop decoding.
- Unknown enum values (`Enum.TryParse` accepts "99") checked with `Enum.IsDefined` -> Other.
- "Delete all data" is always shown as a recovery path.

History: the first fix (same day) read `InvokeAsync<JsonElement[]>` and deserialised each record in its own
try/catch with `double?[]` coordinates. It was replaced when storage moved to binary for performance
(see [[Blazor WebAssembly JS interop is slow for large number arrays]]): `byte[]` fields only arrive through
Blazor's interop converter, which per-record `JsonElement.Deserialize` doesn't use.

Location: `src/Wayscout.Web/wwwroot/js/activityStore.js`, `src/Wayscout.Web/Services/IndexedDbActivityRepository.cs`,
`src/Wayscout.Core/Geo/CoordinateCodec.cs`. See [[Crafted GPX near the poles froze the heatmap]].
