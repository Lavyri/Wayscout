using Microsoft.JSInterop;
using Wayscout.Core.Activities;

namespace Wayscout.Web.Services;

/// <summary>Stores activities in the browser's IndexedDB: no account needed, data stays on the device.</summary>
public sealed class IndexedDbActivityRepository(IJSRuntime js) : IActivityRepository, IAsyncDisposable
{
    private readonly Lazy<Task<IJSObjectReference>> _module =
        new(() => js.InvokeAsync<IJSObjectReference>("import", "./js/activityStore.js").AsTask());

    public async Task<IReadOnlyList<Activity>> GetAllAsync()
    {
        var module = await _module.Value;
        var stored = await module.InvokeAsync<StoredActivity[]>("getAll");
        return stored.Select(ToActivity).OrderByDescending(a => a.StartTime).ToList();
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
    private sealed record StoredActivity(Guid Id, string Name, string Type, DateTimeOffset? StartTime, double[][] Segments);

    private static StoredActivity ToStored(Activity a) => new(
        a.Id,
        a.Name,
        a.Type.ToString(),
        a.StartTime,
        a.Segments.Select(s => s.SelectMany(p => new[] { p.Latitude, p.Longitude }).ToArray()).ToArray());

    private static Activity ToActivity(StoredActivity s) => new(
        s.Id,
        s.Name,
        Enum.TryParse<ActivityType>(s.Type, out var type) ? type : ActivityType.Other,
        s.StartTime,
        s.Segments.Select(ToPoints).ToList());

    private static IReadOnlyList<GeoPoint> ToPoints(double[] flat)
    {
        var points = new GeoPoint[flat.Length / 2];
        for (var i = 0; i < points.Length; i++)
        {
            points[i] = new GeoPoint(flat[2 * i], flat[2 * i + 1]);
        }

        return points;
    }
}
