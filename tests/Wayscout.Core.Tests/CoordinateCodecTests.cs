using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Tests;

public class CoordinateCodecTests
{
    private static readonly GeoPoint Start = new(48.137, 11.575);

    [Fact]
    public void Round_trips_quantized_lines_exactly()
    {
        IReadOnlyList<IReadOnlyList<GeoPoint>> lines =
        [
            GpxTestData.Line(Start, 5).Select(CoordinateCodec.Quantize).ToList(),
            new List<GeoPoint> { new(-33.8688, 151.2093), new(-33.8690, -179.9999) },
        ];

        var (data, lengths) = CoordinateCodec.Encode(lines);
        var decoded = CoordinateCodec.Decode(data, lengths);

        Assert.Equal([5, 2], lengths);
        Assert.Equal(7 * 8, data.Length);
        Assert.Equal(lines.Count, decoded.Count);
        for (var i = 0; i < lines.Count; i++)
        {
            Assert.Equal(lines[i], decoded[i]);
        }
    }

    [Fact]
    public void Quantize_keeps_about_ten_centimetres()
    {
        var p = CoordinateCodec.Quantize(new GeoPoint(48.12345678, 11.98765432));

        Assert.Equal(new GeoPoint(48.123457, 11.987654), p);
        Assert.True(GeoMath.DistanceMeters(p, new GeoPoint(48.12345678, 11.98765432)) < 0.1);
    }

    [Fact]
    public void Decode_drops_invalid_points_and_short_lines()
    {
        IReadOnlyList<IReadOnlyList<GeoPoint>> lines =
        [
            new List<GeoPoint> { new(89.99, 0), new(48.1, 11.5), new(48.2, 11.5) }, // polar point dropped
            new List<GeoPoint> { new(48.1, 11.5), new(89.0, 1) },                    // only one valid point left
        ];
        var (data, lengths) = CoordinateCodec.Encode(lines);

        var decoded = CoordinateCodec.Decode(data, lengths);

        Assert.Equal([new GeoPoint(48.1, 11.5), new GeoPoint(48.2, 11.5)], Assert.Single(decoded));
    }

    [Fact]
    public void Decode_stops_at_lengths_that_do_not_fit_the_data()
    {
        var (data, _) = CoordinateCodec.Encode([GpxTestData.Line(Start, 4)]);

        Assert.Single(CoordinateCodec.Decode(data, [3, 5]));     // second length exceeds the data
        Assert.Empty(CoordinateCodec.Decode(data, [-1, 4]));     // negative length
        Assert.Empty(CoordinateCodec.Decode(data.AsSpan(0, 7), [1])); // truncated data
    }
}

public class GeoBoundsTests
{
    [Fact]
    public void Contains_all_points_of_all_activities()
    {
        var a = new Activity(Guid.NewGuid(), "a", ActivityType.Cycling, null, [[new(48.1, 11.5), new(48.3, 11.4)]]);
        var b = new Activity(Guid.NewGuid(), "b", ActivityType.Running, null, [[new(47.9, 11.7), new(48.0, 11.6)]]);

        Assert.Equal(new GeoBounds(47.9, 11.4, 48.3, 11.7), GeoBounds.Of([a, b]));
    }

    [Fact]
    public void Is_null_without_points() => Assert.Null(GeoBounds.Of([]));
}
