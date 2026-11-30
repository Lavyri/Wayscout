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

    [Theory]
    [InlineData("")]
    [InlineData("""<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="1" lon="2"></trkseg></trk></gpx>""")]
    public async Task Rejects_empty_or_truncated_xml_with_a_line_number(string gpx)
    {
        var ex = await Assert.ThrowsAsync<ActivityImportException>(() =>
            _importer.ImportAsync(GpxTestData.ToStream(gpx), "broken.gpx", ActivityType.Other));

        Assert.StartsWith("Not a valid GPX file (XML error at line", ex.Message);
    }

    [Fact]
    public async Task Rejects_other_xml_documents()
    {
        var ex = await Assert.ThrowsAsync<ActivityImportException>(() =>
            _importer.ImportAsync(GpxTestData.ToStream("<kml><trk /></kml>"), "map.gpx", ActivityType.Other));

        Assert.Equal("Not a GPX file.", ex.Message);
    }

    [Fact]
    public async Task Each_track_becomes_an_activity_named_after_the_metadata_when_unnamed()
    {
        const string gpx = """
            <gpx xmlns="http://www.topografix.com/GPX/1/1">
              <metadata><name>Holiday</name><time>2025-08-01T06:00:00Z</time></metadata>
              <trk><trkseg><trkpt lat="48.1" lon="11.5" /><trkpt lat="48.2" lon="11.5" /></trkseg></trk>
              <trk><name>No points</name><trkseg></trkseg></trk>
              <trk><name>Named</name><type>hiking</type><trkseg><trkpt lat="47.1" lon="11.5" /></trkseg></trk>
              <trk><trkseg><trkpt lat="46.1" lon="11.5" /></trkseg></trk>
            </gpx>
            """;

        var activities = await _importer.ImportAsync(GpxTestData.ToStream(gpx), "file.gpx", ActivityType.Cycling);

        Assert.Equal(["Holiday (1)", "Named", "Holiday (3)"], activities.Select(a => a.Name));
        Assert.Equal([ActivityType.Cycling, ActivityType.Hiking, ActivityType.Cycling], activities.Select(a => a.Type));
        // No point times: the metadata time is used.
        Assert.All(activities, a => Assert.Equal(new DateTimeOffset(2025, 8, 1, 6, 0, 0, TimeSpan.Zero), a.StartTime));
    }

    [Fact]
    public async Task Reads_segments_and_takes_the_first_valid_point_time_ignoring_extensions()
    {
        const string gpx = """
            <gpx xmlns="http://www.topografix.com/GPX/1/1" xmlns:x="urn:ext">
              <trk>
                <name><![CDATA[Ride & more]]></name>
                <extensions><x:time>2000-01-01T00:00:00Z</x:time></extensions>
                <trkseg>
                  <trkpt lat="48.1" lon="11.5"><ele>500</ele><time>garbage</time></trkpt>
                  <trkpt lat="bad" lon="11.5"><time>2026-03-02T10:00:00Z</time></trkpt>
                </trkseg>
                <trkseg />
                <trkseg>
                  <trkpt lat="48.3" lon="11.6"><extensions><x:trkpt lat="1" lon="1" /></extensions></trkpt>
                  <trkpt lat="48.4" lon="11.7"><time>2026-03-02T11:00:00Z</time></trkpt>
                </trkseg>
              </trk>
            </gpx>
            """;

        var activity = Assert.Single(await _importer.ImportAsync(GpxTestData.ToStream(gpx), "file.gpx", ActivityType.Other));

        Assert.Equal("Ride & more", activity.Name);
        Assert.Equal(new DateTimeOffset(2026, 3, 2, 10, 0, 0, TimeSpan.Zero), activity.StartTime);
        Assert.Equal([1, 2], activity.Segments.Select(s => s.Count));
        Assert.Equal(new GeoPoint(48.3, 11.6), activity.Segments[1][0]);
    }
}
