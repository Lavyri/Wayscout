using Wayscout.Core.Activities;

namespace Wayscout.Core.Geo;

public static class GeoMath
{
    private const double MeanEarthRadiusMeters = 6_371_000;
    private const double WebMercatorRadiusMeters = 6_378_137;

    /// <summary>Web Mercator (and so the map) ends here; closer to the poles distances explode towards infinity.</summary>
    public const double MaxMapLatitude = 85.05112878;

    /// <summary>True for real numbers inside the area the map can show.</summary>
    public static bool IsOnMap(GeoPoint p) =>
        double.IsFinite(p.Latitude) && double.IsFinite(p.Longitude) &&
        Math.Abs(p.Latitude) <= MaxMapLatitude && Math.Abs(p.Longitude) <= 180;

    /// <summary>Great-circle distance (haversine).</summary>
    public static double DistanceMeters(GeoPoint a, GeoPoint b)
    {
        var dLat = ToRadians(b.Latitude - a.Latitude);
        var dLon = ToRadians(b.Longitude - a.Longitude);
        var h = Math.Pow(Math.Sin(dLat / 2), 2)
              + Math.Cos(ToRadians(a.Latitude)) * Math.Cos(ToRadians(b.Latitude)) * Math.Pow(Math.Sin(dLon / 2), 2);
        return 2 * MeanEarthRadiusMeters * Math.Asin(Math.Min(1, Math.Sqrt(h)));
    }

    /// <summary>Projects to Web Mercator (EPSG:3857), the projection OpenStreetMap tiles use.</summary>
    public static (double X, double Y) ToWebMercator(GeoPoint p)
    {
        var x = WebMercatorRadiusMeters * ToRadians(p.Longitude);
        var y = WebMercatorRadiusMeters * Math.Log(Math.Tan(Math.PI / 4 + ToRadians(p.Latitude) / 2));
        return (x, y);
    }

    private static double ToRadians(double degrees) => degrees * Math.PI / 180;
}
