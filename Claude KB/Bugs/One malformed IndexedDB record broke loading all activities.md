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

## Fix
- `InvokeAsync<JsonElement[]>("getAll")`, then deserialise each record in its own try/catch
  (`record.Deserialize<StoredActivity>(JsonSerializerOptions.Web)`); bad records are skipped.
- Coordinates typed `double?[]`; pairs with null or off-map values dropped (`GeoMath.IsOnMap`); unknown enum values
  (`Enum.TryParse` accepts "99") checked with `Enum.IsDefined` -> Other.
- "Delete all data" is always shown as a recovery path.

Location: `src/Wayscout.Web/Services/IndexedDbActivityRepository.cs`. See [[Crafted GPX near the poles froze the heatmap]].
