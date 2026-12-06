namespace Wayscout.Web.Components;

/// <param name="City">City to plan the round trip in, as named in the city bounds.</param>
/// <param name="Km">Wanted length of the round trip.</param>
public sealed record RouteRequest(string City, int Km);
