using Wayscout.Core.Activities;

namespace Wayscout.Core.Tests;

public class ActivityTests
{
    [Fact]
    public void Year_is_taken_in_utc()
    {
        // 00:30 on New Year's Day in UTC+2 is still the previous year in UTC, which is how it comes back from storage.
        var activity = Create(new DateTimeOffset(2026, 1, 1, 0, 30, 0, TimeSpan.FromHours(2)));

        Assert.Equal(2025, activity.Year);
    }

    [Fact]
    public void Year_is_null_without_start_time() => Assert.Null(Create(null).Year);

    private static Activity Create(DateTimeOffset? start) =>
        new(Guid.NewGuid(), "a", ActivityType.Other, start, [[new GeoPoint(48.1, 11.5)]]);
}
