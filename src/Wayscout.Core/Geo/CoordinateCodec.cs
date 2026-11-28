using System.Buffers.Binary;
using Wayscout.Core.Activities;

namespace Wayscout.Core.Geo;

/// <summary>
/// Compact binary form for lines of coordinates: little-endian Int32 microdegrees (lat, lon, lat, lon, ...),
/// ~0.1 m precision, plus the number of points per line. Used for storage and for passing data to JavaScript,
/// which is far faster than JSON number arrays in WebAssembly.
/// </summary>
public static class CoordinateCodec
{
    private const double Scale = 1_000_000;
    private const int BytesPerPoint = 8;

    /// <summary>Rounds to the stored precision, so in-memory and reloaded activities are identical.</summary>
    public static GeoPoint Quantize(GeoPoint p) =>
        new(Math.Round(p.Latitude * Scale) / Scale, Math.Round(p.Longitude * Scale) / Scale);

    public static (byte[] Data, int[] Lengths) Encode(IReadOnlyCollection<IReadOnlyList<GeoPoint>> lines)
    {
        var data = new byte[lines.Sum(l => l.Count) * BytesPerPoint];
        var lengths = new int[lines.Count];
        var offset = 0;
        var index = 0;

        foreach (var line in lines)
        {
            lengths[index++] = line.Count;
            foreach (var point in line)
            {
                BinaryPrimitives.WriteInt32LittleEndian(data.AsSpan(offset), (int)Math.Round(point.Latitude * Scale));
                BinaryPrimitives.WriteInt32LittleEndian(data.AsSpan(offset + 4), (int)Math.Round(point.Longitude * Scale));
                offset += BytesPerPoint;
            }
        }

        return (data, lengths);
    }

    /// <summary>
    /// Decodes untrusted data: points outside the map are dropped, lines with fewer than two points are skipped,
    /// and lengths that do not fit the data stop decoding.
    /// </summary>
    public static IReadOnlyList<IReadOnlyList<GeoPoint>> Decode(ReadOnlySpan<byte> data, IReadOnlyList<int> lengths)
    {
        var lines = new List<IReadOnlyList<GeoPoint>>(lengths.Count);
        var available = data.Length / BytesPerPoint;
        var offset = 0;

        foreach (var length in lengths)
        {
            if (length < 0 || length > available)
            {
                break;
            }

            available -= length;
            var points = new List<GeoPoint>(length);
            for (var i = 0; i < length; i++, offset += BytesPerPoint)
            {
                var point = new GeoPoint(
                    BinaryPrimitives.ReadInt32LittleEndian(data[offset..]) / Scale,
                    BinaryPrimitives.ReadInt32LittleEndian(data[(offset + 4)..]) / Scale);
                if (GeoMath.IsOnMap(point))
                {
                    points.Add(point);
                }
            }

            if (points.Count >= 2)
            {
                lines.Add(points);
            }
        }

        return lines;
    }
}
