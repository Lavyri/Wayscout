using Microsoft.AspNetCore.Components;
using Microsoft.JSInterop;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>Draws heat layers with Leaflet on OpenStreetMap tiles.</summary>
public sealed class LeafletMapView(IJSRuntime js) : IMapView, IAsyncDisposable
{
    private IJSObjectReference? _module;

    public async Task InitializeAsync(ElementReference container)
    {
        _module ??= await js.InvokeAsync<IJSObjectReference>("import", "./js/heatmapView.js");
        await _module.InvokeVoidAsync("init", container);
    }

    public async Task RenderAsync(IReadOnlyList<HeatLayer> layers, bool fitToData)
    {
        if (_module is null)
        {
            throw new InvalidOperationException("Call InitializeAsync first.");
        }

        // One multi-polyline per colour keeps the number of Leaflet layers small. Ordered by level across
        // all layers, so the busiest paths are drawn last (on top) whatever their activity type.
        var groups = layers
            .SelectMany(layer => layer.Heatmap.Lines.Select(line => (
                line.Level,
                Color: layer.Colors.GetColor(line.Level, layer.Heatmap.LevelCount),
                line.Points)))
            .GroupBy(x => (x.Level, x.Color))
            .OrderBy(group => group.Key.Level)
            .Select(group => new LineGroup(
                group.Key.Color,
                group.Select(x => x.Points.SelectMany(p => new[] { p.Latitude, p.Longitude }).ToArray()).ToArray()))
            .ToArray();

        await _module.InvokeVoidAsync("render", groups, fitToData);
    }

    public async ValueTask DisposeAsync()
    {
        if (_module is not null)
        {
            await _module.DisposeAsync();
        }
    }

    private sealed record LineGroup(string Color, double[][] Lines);
}
