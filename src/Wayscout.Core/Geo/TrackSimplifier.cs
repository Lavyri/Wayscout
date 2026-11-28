using Wayscout.Core.Activities;

namespace Wayscout.Core.Geo;

/// <summary>Shrinks tracks before they are stored and splits them where the recording jumped (pauses, GPS loss).</summary>
public static class TrackSimplifier
{
    public static IReadOnlyList<IReadOnlyList<GeoPoint>> Simplify(
        IReadOnlyList<GeoPoint> points, double minSpacingMeters, double maxGapMeters)
    {
        var segments = new List<IReadOnlyList<GeoPoint>>();
        var current = new List<GeoPoint>();

        foreach (var point in points)
        {
            if (current.Count == 0)
            {
                current.Add(point);
                continue;
            }

            var distance = GeoMath.DistanceMeters(current[^1], point);
            if (distance > maxGapMeters)
            {
                AddIfLine(segments, current);
                current = [point];
            }
            else if (distance >= minSpacingMeters)
            {
                current.Add(point);
            }
        }

        // Keep the real end of the track even if it is closer than the spacing.
        if (points.Count > 0 && current.Count > 0 && current[^1] != points[^1]
            && GeoMath.DistanceMeters(current[^1], points[^1]) <= maxGapMeters)
        {
            current.Add(points[^1]);
        }

        AddIfLine(segments, current);
        return segments;
    }

    private static void AddIfLine(List<IReadOnlyList<GeoPoint>> segments, List<GeoPoint> segment)
    {
        if (segment.Count >= 2)
        {
            segments.Add(segment);
        }
    }
}
