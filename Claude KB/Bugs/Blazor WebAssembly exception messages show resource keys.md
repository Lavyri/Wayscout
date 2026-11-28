---
date: 2026-11-28
project: Wayscout
tags: [blazor, webassembly, exceptions, bug]
---

# Blazor WebAssembly exception messages show resource keys

## Symptom
Showing `XmlException.Message` in the UI gave `Xml_MessageWithErrorPosition, Xml_InvalidRootData, 1, 1`
instead of a readable text. Works fine in unit tests (normal .NET runtime).

## Root cause
Blazor WebAssembly builds with `UseSystemResourceKeys=true` to shrink the download, so framework exception
messages are replaced by their resource keys.

## Fix / workaround
Don't show framework `ex.Message` to users in WASM. Write your own message and use structured data from the
exception (e.g. `XmlException.LineNumber`). Setting `<UseSystemResourceKeys>false</UseSystemResourceKeys>` would
restore messages at the cost of a larger download.

Location: `src/Wayscout.Core/Import/GpxActivityImporter.cs`. See [[Wayscout heatmap app]].
