using Wayscout.Core.Activities;

namespace Wayscout.Core.Import;

/// <summary>Maps the free-text type found in activity files (Strava, Garmin, Komoot, ...) to <see cref="ActivityType"/>.</summary>
public static class ActivityTypeParser
{
    // Checked in order; the first keyword contained in the value wins ("mountain_biking" -> Cycling).
    private static readonly (string Keyword, ActivityType Type)[] Keywords =
    [
        ("cycl", ActivityType.Cycling),
        ("bik", ActivityType.Cycling),
        ("ride", ActivityType.Cycling),
        ("hik", ActivityType.Hiking),
        ("trek", ActivityType.Hiking),
        ("run", ActivityType.Running),
        ("jog", ActivityType.Running),
        ("walk", ActivityType.Walking),
    ];

    // Numeric codes used by older Strava GPX exports.
    private static readonly Dictionary<string, ActivityType> StravaCodes = new()
    {
        ["1"] = ActivityType.Cycling,
        ["4"] = ActivityType.Hiking,
        ["9"] = ActivityType.Running,
        ["10"] = ActivityType.Walking,
    };

    /// <returns>The matching type, or <c>null</c> when the value is empty or unknown.</returns>
    public static ActivityType? Parse(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var normalized = value.Trim().ToLowerInvariant();
        if (StravaCodes.TryGetValue(normalized, out var stravaType))
        {
            return stravaType;
        }

        foreach (var (keyword, type) in Keywords)
        {
            if (normalized.Contains(keyword, StringComparison.Ordinal))
            {
                return type;
            }
        }

        return null;
    }
}
