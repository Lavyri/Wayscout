using System.Globalization;

namespace Wayscout.Core.Activities;

/// <summary>A recorded activity. A track can consist of several segments (e.g. split by pauses).</summary>
public sealed record Activity(
    Guid Id,
    string Name,
    ActivityType Type,
    DateTimeOffset? StartTime,
    IReadOnlyList<IReadOnlyList<GeoPoint>> Segments)
{
    public int PointCount => Segments.Sum(s => s.Count);

    /// <summary>Identifies the same recording when it is imported twice.</summary>
    public string Fingerprint
    {
        get
        {
            var first = Segments.FirstOrDefault(s => s.Count > 0)?[0];
            return string.Create(CultureInfo.InvariantCulture,
                $"{StartTime?.UtcDateTime:O}|{PointCount}|{first?.Latitude:F5}|{first?.Longitude:F5}");
        }
    }
}
