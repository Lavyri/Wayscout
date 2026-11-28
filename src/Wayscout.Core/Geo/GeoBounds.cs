using Wayscout.Core.Activities;

namespace Wayscout.Core.Geo;

/// <summary>The rectangle (in degrees) that contains a set of points.</summary>
public sealed record GeoBounds(double South, double West, double North, double East)
{
    /// <returns>The bounds of all track points, or <c>null</c> when there are none.</returns>
    public static GeoBounds? Of(IEnumerable<Activity> activities)
    {
        var (south, west, north, east) = (double.MaxValue, double.MaxValue, double.MinValue, double.MinValue);
        var any = false;

        foreach (var point in activities.SelectMany(a => a.Segments).SelectMany(s => s))
        {
            south = Math.Min(south, point.Latitude);
            north = Math.Max(north, point.Latitude);
            west = Math.Min(west, point.Longitude);
            east = Math.Max(east, point.Longitude);
            any = true;
        }

        return any ? new GeoBounds(south, west, north, east) : null;
    }
}
