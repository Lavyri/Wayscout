using Microsoft.AspNetCore.Components;
using Wayscout.Core.Geo;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>The map the heatmap is drawn on. Hides the mapping library (Leaflet) from the components.</summary>
public interface IMapView
{
    /// <param name="localNames">Show place names in the local language instead of English.</param>
    /// <param name="lowHeat">Draw the heat lines thinner, so the base map stays readable.</param>
    /// <param name="cityBounds">Show the official borders of the supported German cities.</param>
    /// <param name="openRoads">Draw the streets inside those cities that no drawn activity used.</param>
    Task InitializeAsync(ElementReference container, bool localNames, bool lowHeat, bool cityBounds, bool openRoads);

    /// <summary>Shows or hides the city borders (Berlin, Munich, Leipzig, Dresden, Hamburg, Frankfurt am Main).</summary>
    Task SetCityBoundsAsync(bool show);

    /// <summary>
    /// Shows or hides, in red, the streets inside the city borders that none of the drawn activities used.
    /// Follows the heat filters (types, years) and the base map's streets in view.
    /// </summary>
    Task SetOpenRoadsAsync(bool show);

    Task SetLocalNamesAsync(bool localNames);

    /// <summary>Thinner, lighter heat lines (<c>true</c>) or the normal ones.</summary>
    Task SetLowHeatAsync(bool lowHeat);

    /// <summary>Moves the map to show the given area.</summary>
    Task ShowAreaAsync(GeoBounds area);

    /// <summary>Completes once the base map has drawn the current area (or after a short timeout).</summary>
    Task WaitForBaseMapAsync();

    Task RenderAsync(IReadOnlyList<HeatLayer> layers, bool fitToData);
}
