using Microsoft.AspNetCore.Components;
using Wayscout.Core.Heatmap;

namespace Wayscout.Web.Services;

/// <summary>The map the heatmap is drawn on. Hides the mapping library (Leaflet) from the components.</summary>
public interface IMapView
{
    Task InitializeAsync(ElementReference container);

    Task RenderAsync(IReadOnlyList<HeatLayer> layers, bool fitToData);
}
