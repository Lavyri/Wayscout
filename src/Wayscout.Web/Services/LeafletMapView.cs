using Microsoft.AspNetCore.Components;
using Microsoft.JSInterop;
using Wayscout.Core.Activities;
using Wayscout.Core.Geo;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>Draws heat layers with Leaflet on OpenStreetMap tiles.</summary>
public sealed class LeafletMapView(IJSRuntime js) : IMapView, IAsyncDisposable
{
    private IJSObjectReference? _module;

    public async Task InitializeAsync(ElementReference container, bool localNames, bool lowHeat, bool cityBounds,
        OpenRoadsMode openRoads, string city)
    {
        _module ??= await js.InvokeAsync<IJSObjectReference>("import", "./js/heatmapView.js");
        await _module.InvokeVoidAsync("init", container, localNames, lowHeat, cityBounds, ToJs(openRoads), city);
    }

    public async Task SetCityBoundsAsync(bool show) =>
        await Module.InvokeVoidAsync("setCityBounds", show);

    public async Task SetOpenRoadsAsync(OpenRoadsMode mode, string city) =>
        await Module.InvokeVoidAsync("setOpenRoads", ToJs(mode), city);

    private static string? ToJs(OpenRoadsMode mode) => mode switch
    {
        OpenRoadsMode.Ways => "ways",
        OpenRoadsMode.Roads => "roads",
        _ => null,
    };

    public async Task<CityOpenRoadsStats> GetCityOpenRoadsStatsAsync(string city) =>
        await Module.InvokeAsync<CityOpenRoadsStats>("getCityOpenRoadsStats", city);

    public async Task StopCityStatsAsync() =>
        await Module.InvokeVoidAsync("stopCityStats");

    public async Task<RouteSummary> GenerateRouteAsync(string city, int km) =>
        await Module.InvokeAsync<RouteSummary>("generateRoute", city, km);

    public async Task DownloadRouteAsync() =>
        await Module.InvokeVoidAsync("downloadRoute");

    public async Task ClearRouteAsync() =>
        await Module.InvokeVoidAsync("clearRoute");

    public async Task SetLocalNamesAsync(bool localNames) =>
        await Module.InvokeVoidAsync("setLocalNames", localNames);

    public async Task SetLowHeatAsync(bool lowHeat) =>
        await Module.InvokeVoidAsync("setLowHeat", lowHeat);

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
                    Lines: group.ToList())))
            .GroupBy(x => (x.Level, x.Color))
            .OrderBy(group => group.Key.Level)
            .Select(group =>
            {
                var lines = group.SelectMany(x => x.Lines).ToList();
                var (data, lengths) = CoordinateCodec.Encode(lines.Select(line => line.Points).ToList());
                // Lowest overlap in the group: "low heat" thins lines by it, so busy-but-not-that-busy
                // stretches that share a colour with very busy ones are never thinned too much.
                return new LineGroup(group.Key.Color, data, lengths, lines.Min(line => line.MinCount));
            })
            .ToArray();

        await Module.InvokeVoidAsync("render", groups, fitToData);
    }

    public async Task ShowHighlightAsync(IReadOnlyList<IReadOnlyList<GeoPoint>>? segments)
    {
        if (segments is null)
        {
            await Module.InvokeVoidAsync("showHighlight", null, null);
            return;
        }

        var (data, lengths) = CoordinateCodec.Encode(segments.ToList());
        await Module.InvokeVoidAsync("showHighlight", data, lengths);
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

    private sealed record LineGroup(string Color, byte[] Coordinates, int[] LineLengths, int MinCount);
}
