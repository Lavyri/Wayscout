using Wayscout.Core.Activities;
using Wayscout.Core.Import;

namespace Wayscout.Core.Tests;

public class GpxActivityImporterTests
{
    private readonly GpxActivityImporter _importer = new();
    private static readonly GeoPoint Start = new(48.137, 11.575);

    [Fact]
    public async Task Reads_name_type_start_time_and_points()
    {
        var gpx = GpxTestData.Track(GpxTestData.Line(Start, 5), name: "Evening Run", type: "running");

        var activity = Assert.Single(await _importer.ImportAsync(GpxTestData.ToStream(gpx), "run.gpx", ActivityType.Other));

        Assert.Equal("Evening Run", activity.Name);
        Assert.Equal(ActivityType.Running, activity.Type);
        Assert.Equal(new DateTimeOffset(2026, 5, 1, 7, 0, 0, TimeSpan.Zero), activity.StartTime);
        Assert.Equal(5, activity.PointCount);
        Assert.Equal(Start, activity.Segments[0][0]);
    }

    [Fact]
    public async Task Uses_fallback_type_and_file_name_when_missing()
    {
        var gpx = GpxTestData.Track(GpxTestData.Line(Start, 3), name: null, type: null);

        var activity = Assert.Single(await _importer.ImportAsync(GpxTestData.ToStream(gpx), "Lunch loop.gpx", ActivityType.Hiking));

        Assert.Equal("Lunch loop", activity.Name);
        Assert.Equal(ActivityType.Hiking, activity.Type);
    }

    [Fact]
    public async Task Reads_gpx_1_0_namespace()
    {
        var gpx = GpxTestData.Track(GpxTestData.Line(Start, 3))
            .Replace("http://www.topografix.com/GPX/1/1", "http://www.topografix.com/GPX/1/0");

        var activities = await _importer.ImportAsync(GpxTestData.ToStream(gpx), "old.gpx", ActivityType.Other);

        Assert.Equal(3, Assert.Single(activities).PointCount);
    }

    [Fact]
    public async Task Rejects_file_without_track_points()
    {
        const string gpx = """<gpx xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="1" lon="2" /></gpx>""";

        await Assert.ThrowsAsync<ActivityImportException>(() =>
            _importer.ImportAsync(GpxTestData.ToStream(gpx), "waypoints.gpx", ActivityType.Other));
    }

    [Fact]
    public async Task Rejects_invalid_xml()
    {
        await Assert.ThrowsAsync<ActivityImportException>(() =>
            _importer.ImportAsync(GpxTestData.ToStream("not xml"), "broken.gpx", ActivityType.Other));
    }
}
