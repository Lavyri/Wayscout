using Wayscout.Core.Activities;

namespace Wayscout.Core.Heatmap;

/// <summary>The colour scales the map uses for each <see cref="HeatColorMode"/>.</summary>
public interface IHeatColorPalette
{
    /// <summary>Scale used when all activity types are combined into one heatmap.</summary>
    IHeatColorScale Combined { get; }

    /// <summary>Scale used for one activity type when colouring by type.</summary>
    IHeatColorScale ForType(ActivityType type);
}
