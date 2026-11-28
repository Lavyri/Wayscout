using System.Text.Json;
using Microsoft.JSInterop;
using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Web.Services;

/// <summary>Stores activities in the browser's IndexedDB: no account needed, data stays on the device.</summary>
public sealed class IndexedDbActivityRepository(IJSRuntime js) : IActivityRepository, IAsyncDisposable
{
    private readonly Lazy<Task<IJSObjectReference>> _module =
        new(() => js.InvokeAsync<IJSObjectReference>("import", "./js/activityStore.js").AsTask());

    public async Task<IReadOnlyList<Activity>> GetAllAsync()
    {
        var module = await _module.Value;
        // Records are read one by one, so a single malformed record cannot hide all the others.
        var records = await module.InvokeAsync<JsonElement[]>("getAll");
        return records.Select(Deserialize).Select(ToActivity).OfType<Activity>().OrderByDescending(a => a.StartTime).ToList();
    }

    public async Task AddAsync(IReadOnlyCollection<Activity> activities)
    {
        var module = await _module.Value;
        // Wrapped explicitly: a typed array alone would bind to the `params object[]` and be split into arguments.
        StoredActivity[] items = [.. activities.Select(ToStored)];
        await module.InvokeVoidAsync("putMany", [items]);
    }

    public async Task ClearAsync()
    {
        var module = await _module.Value;
        await module.InvokeVoidAsync("clear");
    }

    public async ValueTask DisposeAsync()
    {
        if (_module.IsValueCreated)
        {
            await (await _module.Value).DisposeAsync();
        }
    }

    // Storage format: type as text (robust against enum changes), points as flat [lat, lon, ...] arrays.
    // Coordinates are nullable: JavaScript turns NaN/Infinity into null when the data crosses into .NET.
    private sealed record StoredActivity(Guid Id, string? Name, string? Type, DateTimeOffset? StartTime, double?[]?[]? Segments);

    private static StoredActivity? Deserialize(JsonElement record)
    {
        try
        {
            return record.Deserialize<StoredActivity>(JsonSerializerOptions.Web);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static StoredActivity ToStored(Activity a) => new(
        a.Id,
        a.Name,
        a.Type.ToString(),
        a.StartTime,
        a.Segments.Select(s => s.SelectMany(p => new double?[] { p.Latitude, p.Longitude }).ToArray()).ToArray());

    // Stored data is not trusted: anything on this origin (or dev tools) can write to IndexedDB.
    // Unknown types become Other, invalid points are dropped, and activities without a line are skipped.
    private static Activity? ToActivity(StoredActivity? s)
    {
        if (s?.Segments is null)
        {
            return null;
        }

        var segments = s.Segments
            .Select(ToPoints)
            .Where(points => points.Count >= 2)
            .ToList();

        return segments.Count == 0 ? null : new Activity(
            s.Id,
            s.Name ?? "",
            Enum.TryParse<ActivityType>(s.Type, out var type) && Enum.IsDefined(type) ? type : ActivityType.Other,
            s.StartTime,
            segments);
    }

    private static IReadOnlyList<GeoPoint> ToPoints(double?[]? flat)
    {
        var points = new List<GeoPoint>();
        for (var i = 0; i + 1 < (flat?.Length ?? 0); i += 2)
        {
            if (flat![i] is { } lat && flat[i + 1] is { } lon && GeoMath.IsOnMap(new GeoPoint(lat, lon)))
            {
                points.Add(new GeoPoint(lat, lon));
            }
        }

        return points;
    }
}
