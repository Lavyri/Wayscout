using Microsoft.AspNetCore.Components;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>The map the heatmap is drawn on. Hides the mapping library (Leaflet) from the components.</summary>
public interface IMapView
{
    /// <param name="localNames">Show place names in the local language instead of English.</param>
    Task InitializeAsync(ElementReference container, bool localNames);

    Task SetLocalNamesAsync(bool localNames);

    Task RenderAsync(IReadOnlyList<HeatLayer> layers, bool fitToData);
}
