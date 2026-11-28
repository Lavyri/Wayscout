using Microsoft.AspNetCore.Components;
using Microsoft.JSInterop;
using Wayscout.Core.Geo;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>Draws heat layers with Leaflet on OpenStreetMap tiles.</summary>
public sealed class LeafletMapView(IJSRuntime js) : IMapView, IAsyncDisposable
{
    private IJSObjectReference? _module;

    public async Task InitializeAsync(ElementReference container, bool localNames)
    {
        _module ??= await js.InvokeAsync<IJSObjectReference>("import", "./js/heatmapView.js");
        await _module.InvokeVoidAsync("init", container, localNames);
    }

    public async Task SetLocalNamesAsync(bool localNames) =>
        await Module.InvokeVoidAsync("setLocalNames", localNames);

    public async Task ShowAreaAsync(GeoBounds area) =>
        await Module.InvokeVoidAsync("showArea", area.South, area.West, area.North, area.East);

    public async Task WaitForBaseMapAsync() =>
        await Module.InvokeVoidAsync("whenBaseMapDrawn");

    public async Task RenderAsync(IReadOnlyList<HeatLayer> layers, bool fitToData)
    {
        // One multi-polyline per colour keeps the number of Leaflet layers small. Ordered by level across
        // all layers, so the busiest paths are drawn last (on top) whatever their activity type.
        // Coordinates go over as binary (CoordinateCodec): JSON number arrays are slow in WebAssembly.
        var groups = layers
            .SelectMany(layer => layer.Heatmap.Lines
                .GroupBy(line => line.Level)
                .Select(group => (Level: group.Key, Color: layer.Colors.GetColor(group.Key, layer.Heatmap.LevelCount),
                    Lines: group.Select(line => line.Points))))
            .GroupBy(x => (x.Level, x.Color))
            .OrderBy(group => group.Key.Level)
            .Select(group =>
            {
                var (data, lengths) = CoordinateCodec.Encode(group.SelectMany(x => x.Lines).ToList());
                return new LineGroup(group.Key.Color, data, lengths);
            })
            .ToArray();

        await Module.InvokeVoidAsync("render", groups, fitToData);
    }

    private IJSObjectReference Module =>
        _module ?? throw new InvalidOperationException("Call InitializeAsync first.");

    public async ValueTask DisposeAsync()
    {
        if (_module is not null)
        {
            await _module.DisposeAsync();
        }
    }

    private sealed record LineGroup(string Color, byte[] Coordinates, int[] LineLengths);
}
