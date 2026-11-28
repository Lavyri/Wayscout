using Microsoft.AspNetCore.Components;
using Microsoft.JSInterop;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>Draws the heatmap with Leaflet on OpenStreetMap tiles.</summary>
public sealed class LeafletMapView(IJSRuntime js, IHeatColorScale colorScale) : IMapView, IAsyncDisposable
{
    private IJSObjectReference? _module;

    public async Task InitializeAsync(ElementReference container)
    {
        _module ??= await js.InvokeAsync<IJSObjectReference>("import", "./js/heatmapView.js");
        await _module.InvokeVoidAsync("init", container);
    }

    public async Task RenderAsync(HeatmapResult heatmap, bool fitToData)
    {
        if (_module is null)
        {
            throw new InvalidOperationException("Call InitializeAsync first.");
        }

        // One multi-polyline per level keeps the number of Leaflet layers small.
        var groups = heatmap.Lines
            .GroupBy(line => line.Level)
            .OrderBy(group => group.Key)
            .Select(group => new LineGroup(
                colorScale.GetColor(group.Key, heatmap.LevelCount),
                group.Select(line => line.Points.SelectMany(p => new[] { p.Latitude, p.Longitude }).ToArray()).ToArray()))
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
