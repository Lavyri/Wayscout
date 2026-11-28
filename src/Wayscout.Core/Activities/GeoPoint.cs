namespace Wayscout.Core.Activities;

/// <summary>A WGS84 coordinate in decimal degrees.</summary>
public readonly record struct GeoPoint(double Latitude, double Longitude);
