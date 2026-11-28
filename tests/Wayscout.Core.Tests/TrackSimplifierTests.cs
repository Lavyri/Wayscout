using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Tests;

public class TrackSimplifierTests
{
    private static readonly GeoPoint Start = new(48.137, 11.575);

    [Fact]
    public void Drops_points_closer_than_spacing_but_keeps_the_end()
    {
        var points = GpxTestData.Line(Start, 11, spacingMeters: 1); // 10 m long, 1 m apart

        var segment = Assert.Single(TrackSimplifier.Simplify(points, minSpacingMeters: 4.5, maxGapMeters: 500));

        Assert.Equal([points[0], points[5], points[10]], segment);
    }

    [Fact]
    public void Splits_track_at_large_gaps()
    {
        var first = GpxTestData.Line(Start, 5);
        var second = GpxTestData.Line(new GeoPoint(48.2, 11.575), 5); // ~7 km north

        var segments = TrackSimplifier.Simplify([.. first, .. second], minSpacingMeters: 5, maxGapMeters: 500);

        Assert.Equal(2, segments.Count);
        Assert.All(segments, s => Assert.Equal(5, s.Count));
    }
}
