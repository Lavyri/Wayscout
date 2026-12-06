using Wayscout.Core.Activities;

namespace Wayscout.Core.Heatmap;

/// <param name="CellSizeMeters">Grid size (Web Mercator units) used to decide whether two tracks used the same path.</param>
/// <param name="LevelCount">Number of discrete heat levels (colour steps).</param>
/// <param name="SmoothingRadius">
/// Track pieces on each side considered when smoothing counts. Peaks shorter than about twice this
/// (e.g. crossing a busy road) are ignored.
/// </param>
public sealed record HeatmapOptions(double CellSizeMeters = 25, int LevelCount = 8, int SmoothingRadius = 3);

/// <summary>A polyline drawn in a single heat level (0 = least travelled).</summary>
/// <param name="MinCount">Fewest distinct activities sharing any piece of this line (smoothed).</param>
public sealed record HeatLine(IReadOnlyList<GeoPoint> Points, int Level, int MinCount);

/// <param name="MaxCount">Highest number of distinct activities sharing one path.</param>
public sealed record HeatmapResult(IReadOnlyList<HeatLine> Lines, int LevelCount, int MaxCount)
{
    public static HeatmapResult Empty(int levelCount) => new([], levelCount, 0);
}
