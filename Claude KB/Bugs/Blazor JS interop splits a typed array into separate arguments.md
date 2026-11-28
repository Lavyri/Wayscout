---
date: 2026-11-28
project: Wayscout
tags: [blazor, js-interop, csharp, bug]
---

# Blazor JS interop splits a typed array into separate arguments

## Symptom
`module.InvokeVoidAsync("putMany", items)` with `items` being a `StoredActivity[]`: the JS function received
only the first element as its parameter -> `TypeError: items.forEach is not a function`.

## Root cause
`InvokeVoidAsync(string identifier, params object?[]? args)`. Thanks to array covariance a `StoredActivity[]`
*is* an `object[]`, so C# passes it as the params array itself. Each element becomes its own JS argument.
Happens with any reference-type array passed as the **only** argument (value-type arrays like `double[]` are not affected).

## Fix
Wrap it explicitly so the array is one argument:

```csharp
StoredActivity[] items = [.. activities.Select(ToStored)];
await module.InvokeVoidAsync("putMany", [items]);   // or new object[] { items }
```

Location: `src/Wayscout.Web/Services/IndexedDbActivityRepository.cs`. See [[Wayscout heatmap app]].
