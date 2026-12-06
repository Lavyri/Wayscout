namespace Wayscout.Web.Services;

/// <summary>
/// Open-roads counts for a whole city. <see cref="Done"/> of <see cref="Total"/> map tiles are counted so far
/// (<see cref="Total"/> is 0 when open roads are off).
/// </summary>
public sealed record CityOpenRoadsStats(int Done, int Total, int Failed, double OpenKm, double TotalKm);

/// <summary>A planned round trip: its length, how much of it is on open roads, and whether it starts at the
/// city centre because the map centre was outside the chosen city.</summary>
public sealed record RouteSummary(double LengthKm, double OpenKm, bool FromCentre);
