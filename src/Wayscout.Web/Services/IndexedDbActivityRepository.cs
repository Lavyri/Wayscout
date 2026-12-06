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
        // activityStore.js only passes well-typed records; the codec drops invalid points.
        var stored = await module.InvokeAsync<StoredActivity[]>("getAll");
        return stored.Select(ToActivity).OfType<Activity>().OrderByDescending(a => a.StartTime).ToList();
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

    public async Task<Guid?> GetLastImportedIdAsync()
    {
        var module = await _module.Value;
        var id = await module.InvokeAsync<string?>("getLastImportedId");
        return Guid.TryParse(id, out var guid) ? guid : null;
    }

    public async Task SetLastImportedIdAsync(Guid? id)
    {
        var module = await _module.Value;
        await module.InvokeVoidAsync("setLastImportedId", id?.ToString());
    }

    public async ValueTask DisposeAsync()
    {
        if (_module.IsValueCreated)
        {
            await (await _module.Value).DisposeAsync();
        }
    }

    // Type as text (robust against enum changes); coordinates binary (see CoordinateCodec), sent without JSON encoding.
    private sealed record StoredActivity(
        Guid Id, string? Name, string? Type, DateTimeOffset? StartTime, byte[]? Coordinates, int[]? SegmentLengths);

    private static StoredActivity ToStored(Activity a)
    {
        var (data, lengths) = CoordinateCodec.Encode(a.Segments);
        return new StoredActivity(a.Id, a.Name, a.Type.ToString(), a.StartTime, data, lengths);
    }

    private static Activity? ToActivity(StoredActivity s)
    {
        var segments = CoordinateCodec.Decode(s.Coordinates ?? [], s.SegmentLengths ?? []);
        return segments.Count == 0 ? null : new Activity(
            s.Id,
            s.Name ?? "",
            Enum.TryParse<ActivityType>(s.Type, out var type) && Enum.IsDefined(type) ? type : ActivityType.Other,
            s.StartTime,
            segments);
    }
}
