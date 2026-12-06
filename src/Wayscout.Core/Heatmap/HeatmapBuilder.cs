using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Heatmap;

/// <summary>
/// Line-based heatmap:
/// 1. The map is divided into grid cells; every cell counts how many different activities passed through it.
/// 2. Each track piece gets the count of the cell it lies in, smoothed along the track so that short
///    spikes (crossing another busy path at a junction) do not light up.
/// 3. Consecutive pieces of the same heat level are merged into one polyline.
/// Runs in the browser (WebAssembly), so hot loops avoid repeated projections, delegates and logarithms.
/// </summary>
public sealed class HeatmapBuilder(HeatmapOptions options) : IHeatmapBuilder
{
    /// <summary>
    /// Upper bound on samples per track piece. Valid pieces (at most 500 m, inside the map's latitude range) need
    /// fewer than 470; the cap keeps crafted or corrupted stored data from freezing the browser.
    /// </summary>
    private const int MaxSamplesPerPiece = 512;

    public HeatmapResult Build(IEnumerable<Activity> activities)
    {
        // Every point is projected to Web Mercator once; all later steps work on these arrays.
        var projected = activities
            .Select(a => a.Segments.Select(s => (Points: s, Xy: Project(s))).ToArray())
            .ToList();

        var cellCounts = CountActivitiesPerCell(projected);
        if (cellCounts.Count == 0)
        {
            return HeatmapResult.Empty(options.LevelCount);
        }

        var segments = projected.SelectMany(a => a).ToList();
        var pieceCounts = segments.Select(s => SmoothedPieceCounts(s.Xy, cellCounts)).ToList();
        var maxCount = pieceCounts.SelectMany(c => c).DefaultIfEmpty(0).Max();
        var levelByCount = Enumerable.Range(0, maxCount + 1).Select(c => ToLevel(c, maxCount)).ToArray();

        var lines = segments
            .Zip(pieceCounts)
            .SelectMany(x => SplitByLevel(x.First.Points, x.Second, levelByCount))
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

    /// <summary>Web Mercator coordinates as [x0, y0, x1, y1, ...].</summary>
    private static double[] Project(IReadOnlyList<GeoPoint> segment)
    {
        var xy = new double[segment.Count * 2];
        for (var i = 0; i < segment.Count; i++)
        {
            (xy[2 * i], xy[2 * i + 1]) = GeoMath.ToWebMercator(segment[i]);
        }

        return xy;
    }

    private Dictionary<long, int> CountActivitiesPerCell(List<(IReadOnlyList<GeoPoint> Points, double[] Xy)[]> activities)
    {
        var counts = new Dictionary<long, int>();
        var visited = new HashSet<long>();

        foreach (var segments in activities)
        {
            visited.Clear();
            foreach (var (_, xy) in segments)
            {
                for (var i = 2; i + 1 < xy.Length; i += 2)
                {
                    AddCellsAlong(xy[i - 2], xy[i - 1], xy[i], xy[i + 1], visited);
                }
            }

            foreach (var cell in visited)
            {
                counts[cell] = counts.GetValueOrDefault(cell) + 1;
            }
        }

        return counts;
    }

    // Samples the piece at half a cell so no cell along the way is skipped.
    private void AddCellsAlong(double x1, double y1, double x2, double y2, HashSet<long> cells)
    {
        var dx = x2 - x1;
        var dy = y2 - y1;
        var length = Math.Sqrt(dx * dx + dy * dy);
        var steps = double.IsFinite(length)
            ? (int)Math.Clamp(Math.Ceiling(length / (options.CellSizeMeters / 2)), 1, MaxSamplesPerPiece)
            : 1;

        for (var s = 0; s <= steps; s++)
        {
            var t = (double)s / steps;
            cells.Add(CellKey(x1 + dx * t, y1 + dy * t));
        }
    }

    /// <summary>
    /// Count for every piece (point i to i+1) of the segment. A morphological opening (min, then max over
    /// a window) removes peaks shorter than the window but keeps long busy stretches at full value.
    /// </summary>
    private int[] SmoothedPieceCounts(double[] xy, Dictionary<long, int> cellCounts)
    {
        var raw = new int[Math.Max(0, xy.Length / 2 - 1)];
        for (var i = 0; i < raw.Length; i++)
        {
            var midX = (xy[2 * i] + xy[2 * i + 2]) / 2;
            var midY = (xy[2 * i + 1] + xy[2 * i + 3]) / 2;
            raw[i] = cellCounts.GetValueOrDefault(CellKey(midX, midY), 1);
        }

        var radius = options.SmoothingRadius;
        return SlidingWindow(SlidingWindow(raw, radius, takeMin: true), radius, takeMin: false);
    }

    private static int[] SlidingWindow(int[] values, int radius, bool takeMin)
    {
        var result = new int[values.Length];
        for (var i = 0; i < values.Length; i++)
        {
            var value = values[i];
            var end = Math.Min(values.Length - 1, i + radius);
            for (var j = Math.Max(0, i - radius); j <= end; j++)
            {
                value = takeMin ? Math.Min(value, values[j]) : Math.Max(value, values[j]);
            }

            result[i] = value;
        }

        return result;
    }

    private static IEnumerable<HeatLine> SplitByLevel(IReadOnlyList<GeoPoint> segment, int[] pieceCounts, int[] levelByCount)
    {
        List<GeoPoint>? current = null;
        var currentLevel = -1;
        var currentMin = 0;

        for (var i = 0; i < pieceCounts.Length; i++)
        {
            var level = levelByCount[pieceCounts[i]];
            if (level != currentLevel)
            {
                if (current is not null)
                {
                    yield return new HeatLine(current, currentLevel, currentMin);
                }

                current = [segment[i]];
                currentLevel = level;
                currentMin = pieceCounts[i];
            }

            current!.Add(segment[i + 1]);
            currentMin = Math.Min(currentMin, pieceCounts[i]);
        }

        if (current is not null)
        {
            yield return new HeatLine(current, currentLevel, currentMin);
        }
    }

    private long CellKey(double x, double y)
    {
        var column = (long)Math.Floor(x / options.CellSizeMeters);
        var row = (long)Math.Floor(y / options.CellSizeMeters);
        return (column << 32) ^ (row & 0xFFFFFFFF);
    }
}
