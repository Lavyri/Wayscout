using Wayscout.Core.Activities;

namespace Wayscout.Core.Heatmap;

public enum HeatColorMode
{
    /// <summary>One heatmap over all visible activities, coloured light violet to deep purple.</summary>
    Combined,

    /// <summary>One heatmap per activity type, each in its own hue from light to dark.</summary>
    ByActivityType,
}

/// <summary>A heatmap together with the colours to draw it in.</summary>
/// <param name="Type">The activity type the layer shows, or <c>null</c> when it combines all types.</param>
public sealed record HeatLayer(ActivityType? Type, HeatmapResult Heatmap, IHeatColorScale Colors);

/// <summary>Splits activities into the heat layers needed for the chosen <see cref="HeatColorMode"/>.</summary>
public sealed class HeatLayerBuilder(IHeatmapBuilder heatmapBuilder, IHeatColorPalette palette)
{
    public IReadOnlyList<HeatLayer> Build(IEnumerable<Activity> activities, HeatColorMode mode) => mode switch
    {
        HeatColorMode.ByActivityType => activities
            .GroupBy(a => a.Type)
            .OrderBy(g => g.Key)
            .Select(g => new HeatLayer(g.Key, heatmapBuilder.Build(g), palette.ForType(g.Key)))
            .ToList(),
        _ => [new HeatLayer(null, heatmapBuilder.Build(activities), palette.Combined)],
    };
}
