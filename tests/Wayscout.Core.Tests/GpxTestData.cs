using System.Globalization;
using System.Text;
using Wayscout.Core.Activities;

namespace Wayscout.Core.Tests;

internal static class GpxTestData
{
    /// <summary>Builds a GPX 1.1 document with one track along the given points.</summary>
    public static string Track(IEnumerable<GeoPoint> points, string? name = "Morning Ride", string? type = "cycling",
        DateTimeOffset? start = null)
    {
        var time = start ?? new DateTimeOffset(2026, 5, 1, 7, 0, 0, TimeSpan.Zero);
        var sb = new StringBuilder();
        sb.AppendLine("""<?xml version="1.0" encoding="UTF-8"?>""");
        sb.AppendLine("""<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><trk>""");
        if (name is not null) sb.AppendLine($"<name>{name}</name>");
        if (type is not null) sb.AppendLine($"<type>{type}</type>");
        sb.AppendLine("<trkseg>");
        foreach (var p in points)
        {
            sb.AppendLine(string.Create(CultureInfo.InvariantCulture,
                $"""<trkpt lat="{p.Latitude}" lon="{p.Longitude}"><time>{time:yyyy-MM-ddTHH:mm:ssZ}</time></trkpt>"""));
            time = time.AddSeconds(5);
        }

        sb.AppendLine("</trkseg></trk></gpx>");
        return sb.ToString();
    }

    /// <summary>Points heading east from the start, spaced roughly <paramref name="spacingMeters"/> apart.</summary>
    public static List<GeoPoint> Line(GeoPoint start, int count, double spacingMeters = 10)
    {
        var degreesPerMeter = 1 / (111_320 * Math.Cos(start.Latitude * Math.PI / 180));
        return Enumerable.Range(0, count)
            .Select(i => start with { Longitude = start.Longitude + i * spacingMeters * degreesPerMeter })
            .ToList();
    }

    public static Stream ToStream(string content) => new MemoryStream(Encoding.UTF8.GetBytes(content));
}
