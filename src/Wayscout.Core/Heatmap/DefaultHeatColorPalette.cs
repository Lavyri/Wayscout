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
            [ActivityType.Cycling] = new GradientColorScale("#4dabf7", "#1c7ed6", "#0b2e6b"), // blue
            [ActivityType.Running] = new GradientColorScale("#ff6b6b", "#e03131", "#6e0909"), // red
            [ActivityType.Walking] = new GradientColorScale("#f783ac", "#e64980", "#6b0f3a"), // pink
            [ActivityType.Hiking] = new GradientColorScale("#40c057", "#2b8a3e", "#0b4a1a"),  // green
            [ActivityType.Other] = new GradientColorScale("#9775fa", "#7048e8", "#2b1170"),   // violet
        };

    public IHeatColorScale Combined { get; } = new GradientColorScale("#ffd000", "#ff9800", "#e52b00", "#9b0000");

    public IHeatColorScale ForType(ActivityType type) => ByType.GetValueOrDefault(type, Combined);
}
