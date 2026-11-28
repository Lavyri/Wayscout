using Wayscout.Core.Activities;

namespace Wayscout.Core.Heatmap;

/// <summary>
/// Combined: yellow for rarely used paths, through orange to deep red for the busiest.
/// By type: one hue per type, from light (rarely used) to dark (busiest).
/// </summary>
public sealed class DefaultHeatColorPalette : IHeatColorPalette
{
    private static readonly IReadOnlyDictionary<ActivityType, IHeatColorScale> ByType =
        new Dictionary<ActivityType, IHeatColorScale>
        {
            [ActivityType.Cycling] = new GradientColorScale("#74c0fc", "#1c7ed6", "#0b2e6b"), // blue
            [ActivityType.Running] = new GradientColorScale("#ff8a80", "#e03131", "#6e0909"), // red
            [ActivityType.Walking] = new GradientColorScale("#faa2c1", "#e64980", "#6b0f3a"), // pink
            [ActivityType.Hiking] = new GradientColorScale("#69db7c", "#2f9e44", "#0b4a1a"),  // green
            [ActivityType.Other] = new GradientColorScale("#b197fc", "#7048e8", "#2b1170"),   // violet
        };

    public IHeatColorScale Combined { get; } = new GradientColorScale("#ffe600", "#ff9800", "#e52b00", "#9b0000");

    public IHeatColorScale ForType(ActivityType type) => ByType.GetValueOrDefault(type, Combined);
}
