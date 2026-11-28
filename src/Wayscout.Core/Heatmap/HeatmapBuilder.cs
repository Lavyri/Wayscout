using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Heatmap;

/// <summary>
/// Line-based heatmap:
/// 1. The map is divided into grid cells; every cell counts how many different activities passed through it.
/// 2. Each track piece gets the count of the cell it lies in, smoothed along the track so that short
///    spikes (crossing another busy path at a junction) do not light up.
/// 3. Consecutive pieces of the same heat level are merged into one polyline.
/// </summary>
public sealed class HeatmapBuilder(HeatmapOptions options) : IHeatmapBuilder
{
    public HeatmapResult Build(IEnumerable<Activity> activities)
    {
        var list = activities.ToList();
        var segments = list.SelectMany(a => a.Segments).ToList();
        var cellCounts = CountActivitiesPerCell(list);
        if (cellCounts.Count == 0)
        {
            return HeatmapResult.Empty(options.LevelCount);
        }

        var pieceCounts = segments.Select(s => SmoothedPieceCounts(s, cellCounts)).ToList();
        var maxCount = pieceCounts.SelectMany(c => c).DefaultIfEmpty(0).Max();

        var lines = segments
            .Zip(pieceCounts)
            .SelectMany(x => SplitByLevel(x.First, x.Second, maxCount))
            .OrderBy(line => line.Level) // hottest lines are drawn last, i.e. on top
            .ToList();

        return new HeatmapResult(lines, options.LevelCount, maxCount);
    }

    /// <summary>Maps a count to a level using a log scale, so one very busy road does not wash out the rest.</summary>
    public int ToLevel(int count, int maxCount)
    {
        if (maxCount <= 1 || count <= 1)
        {
            return 0;
        }

        var t = Math.Log(Math.Min(count, maxCount)) / Math.Log(maxCount);
        return (int)Math.Round(t * (options.LevelCount - 1));
    }

    private Dictionary<long, int> CountActivitiesPerCell(IEnumerable<Activity> activities)
    {
        var counts = new Dictionary<long, int>();
        var visited = new HashSet<long>();

        foreach (var activity in activities)
        {
            visited.Clear();
            foreach (var segment in activity.Segments)
            {
                for (var i = 1; i < segment.Count; i++)
                {
                    AddCellsAlong(segment[i - 1], segment[i], visited);
                }
            }

            foreach (var cell in visited)
            {
                counts[cell] = counts.GetValueOrDefault(cell) + 1;
            }
        }

        return counts;
    }

    /// <summary>
    /// Upper bound on samples per track piece. Valid pieces (at most 500 m, inside the map's latitude range) need
    /// fewer than 470; the cap keeps crafted or corrupted stored data from freezing the browser.
    /// </summary>
    private const int MaxSamplesPerPiece = 512;

    // Samples the segment at half a cell so no cell along the way is skipped.
    private void AddCellsAlong(GeoPoint from, GeoPoint to, HashSet<long> cells)
    {
        var (x1, y1) = GeoMath.ToWebMercator(from);
        var (x2, y2) = GeoMath.ToWebMercator(to);
        var length = Math.Sqrt(Math.Pow(x2 - x1, 2) + Math.Pow(y2 - y1, 2));
        var steps = double.IsFinite(length)
            ? (int)Math.Clamp(Math.Ceiling(length / (options.CellSizeMeters / 2)), 1, MaxSamplesPerPiece)
            : 1;

        for (var s = 0; s <= steps; s++)
        {
            var t = (double)s / steps;
            cells.Add(CellKey(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t));
        }
    }

    /// <summary>
    /// Count for every piece (point i-1 to i) of the segment. A morphological opening (min, then max over
    /// a window) removes peaks shorter than the window but keeps long busy stretches at full value.
    /// </summary>
    private int[] SmoothedPieceCounts(IReadOnlyList<GeoPoint> segment, Dictionary<long, int> cellCounts)
    {
        var raw = new int[Math.Max(0, segment.Count - 1)];
        for (var i = 0; i < raw.Length; i++)
        {
            raw[i] = cellCounts.GetValueOrDefault(CellKeyOfMidpoint(segment[i], segment[i + 1]), 1);
        }

        var radius = options.SmoothingRadius;
        return SlidingWindow(SlidingWindow(raw, radius, Math.Min), radius, Math.Max);
    }

    private static int[] SlidingWindow(int[] values, int radius, Func<int, int, int> combine)
    {
        var result = new int[values.Length];
        for (var i = 0; i < values.Length; i++)
        {
            var value = values[i];
            for (var j = Math.Max(0, i - radius); j <= Math.Min(values.Length - 1, i + radius); j++)
            {
                value = combine(value, values[j]);
            }

            result[i] = value;
        }

        return result;
    }

    private IEnumerable<HeatLine> SplitByLevel(IReadOnlyList<GeoPoint> segment, int[] pieceCounts, int maxCount)
    {
        List<GeoPoint>? current = null;
        var currentLevel = -1;

        for (var i = 0; i < pieceCounts.Length; i++)
        {
            var level = ToLevel(pieceCounts[i], maxCount);
            if (level != currentLevel)
            {
                if (current is not null)
                {
                    yield return new HeatLine(current, currentLevel);
                }

                current = [segment[i]];
                currentLevel = level;
            }

            current!.Add(segment[i + 1]);
        }

        if (current is not null)
        {
            yield return new HeatLine(current, currentLevel);
        }
    }

    private long CellKeyOfMidpoint(GeoPoint a, GeoPoint b)
    {
        var (x1, y1) = GeoMath.ToWebMercator(a);
        var (x2, y2) = GeoMath.ToWebMercator(b);
        return CellKey((x1 + x2) / 2, (y1 + y2) / 2);
    }

    private long CellKey(double x, double y)
    {
        var column = (long)Math.Floor(x / options.CellSizeMeters);
        var row = (long)Math.Floor(y / options.CellSizeMeters);
        return (column << 32) ^ (row & 0xFFFFFFFF);
    }
}
