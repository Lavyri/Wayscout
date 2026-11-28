using Microsoft.AspNetCore.Components;
using Wayscout.Core.Geo;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>The map the heatmap is drawn on. Hides the mapping library (Leaflet) from the components.</summary>
public interface IMapView
{
    /// <param name="localNames">Show place names in the local language instead of English.</param>
    Task InitializeAsync(ElementReference container, bool localNames);

    Task SetLocalNamesAsync(bool localNames);

    /// <summary>Moves the map to show the given area.</summary>
    Task ShowAreaAsync(GeoBounds area);

    /// <summary>Completes once the base map has drawn the current area (or after a short timeout).</summary>
    Task WaitForBaseMapAsync();

    Task RenderAsync(IReadOnlyList<HeatLayer> layers, bool fitToData);
}
