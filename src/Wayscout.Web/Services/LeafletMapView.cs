using Microsoft.AspNetCore.Components;
using Microsoft.JSInterop;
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

    public async Task RenderAsync(IReadOnlyList<HeatLayer> layers, bool fitToData)
    {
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

    private sealed record LineGroup(string Color, double[][] Lines);
}
