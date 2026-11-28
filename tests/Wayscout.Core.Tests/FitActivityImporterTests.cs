using Stopwatch = System.Diagnostics.Stopwatch;
using Wayscout.Core.Activities;
using Wayscout.Core.Import;

namespace Wayscout.Core.Tests;

public class FitActivityImporterTests
{
    private readonly FitActivityImporter _importer = new();
    private static readonly GeoPoint Start = new(48.137, 11.575);

    [Fact]
    public async Task Reads_points_start_time_and_sport()
    {
        var fit = new FitTestData().Points(GpxTestData.Line(Start, 5)).Session(sport: 1).ToStream();

        var activity = Assert.Single(await _importer.ImportAsync(fit, "Morning run.fit", ActivityType.Other));

        Assert.Equal("Morning run", activity.Name);
        Assert.Equal(ActivityType.Running, activity.Type);
        Assert.Equal(FitTestData.DefaultStart, activity.StartTime);
        Assert.Equal(5, activity.PointCount);
        Assert.Equal(Start.Latitude, activity.Segments[0][0].Latitude, 6);
        Assert.Equal(Start.Longitude, activity.Segments[0][0].Longitude, 6);
    }

    [Theory]
    [InlineData((byte)2, ActivityType.Cycling)]
    [InlineData((byte)21, ActivityType.Cycling)]
    [InlineData((byte)11, ActivityType.Walking)]
    [InlineData((byte)17, ActivityType.Hiking)]
    [InlineData((byte)5, ActivityType.Hiking)] // swimming: unknown -> fallback
    public async Task Maps_sport_or_uses_fallback(byte sport, ActivityType expected)
    {
        var fit = new FitTestData().Points(GpxTestData.Line(Start, 3)).Session(sport).ToStream();

        var activity = Assert.Single(await _importer.ImportAsync(fit, "a.fit", ActivityType.Hiking));

        Assert.Equal(expected, activity.Type);
    }

    [Fact]
    public async Task Uses_fallback_type_without_session()
    {
        var fit = new FitTestData().Points(GpxTestData.Line(Start, 3)).ToStream();

        var activity = Assert.Single(await _importer.ImportAsync(fit, "a.fit", ActivityType.Walking));

        Assert.Equal(ActivityType.Walking, activity.Type);
    }

    [Fact]
    public async Task Reads_big_endian_messages()
    {
        var fit = new FitTestData(bigEndian: true).Points(GpxTestData.Line(Start, 4)).Session(2).ToStream();

        var activity = Assert.Single(await _importer.ImportAsync(fit, "a.fit", ActivityType.Other));

        Assert.Equal(4, activity.PointCount);
        Assert.Equal(ActivityType.Cycling, activity.Type);
        Assert.Equal(Start.Latitude, activity.Segments[0][0].Latitude, 6);
    }

    [Fact]
    public async Task Timer_stop_starts_a_new_segment()
    {
        var fit = new FitTestData()
            .Points(GpxTestData.Line(Start, 3))
            .TimerStop()
            .Points(GpxTestData.Line(Start with { Latitude = 48.2 }, 2), FitTestData.DefaultStart.AddHours(1))
            .ToStream();

        var activity = Assert.Single(await _importer.ImportAsync(fit, "a.fit", ActivityType.Other));

        Assert.Equal([3, 2], activity.Segments.Select(s => s.Count));
    }

    [Fact]
    public async Task Skips_records_without_position()
    {
        var fit = new FitTestData()
            .InvalidPoint(FitTestData.DefaultStart.AddSeconds(-30))
            .Points(GpxTestData.Line(Start, 3))
            .ToStream();

        var activity = Assert.Single(await _importer.ImportAsync(fit, "a.fit", ActivityType.Other));

        Assert.Equal(3, activity.PointCount);
        Assert.Equal(FitTestData.DefaultStart, activity.StartTime); // first point *with* a position
    }

    [Fact]
    public async Task Truncated_file_keeps_the_complete_records()
    {
        var bytes = new FitTestData().Points(GpxTestData.Line(Start, 5)).ToBytes();

        var truncated = new MemoryStream(bytes[..^9]); // CRC + half of the last record

        var activity = Assert.Single(await _importer.ImportAsync(truncated, "a.fit", ActivityType.Other));
        Assert.Equal(4, activity.PointCount);
    }

    [Fact]
    public async Task Chained_files_give_one_activity_each()
    {
        var first = new FitTestData().Points(GpxTestData.Line(Start, 3)).ToBytes();
        var second = new FitTestData().Points(GpxTestData.Line(Start, 4)).ToBytes();

        var activities = await _importer.ImportAsync(new MemoryStream([.. first, .. second]), "day.fit", ActivityType.Other);

        Assert.Equal(["day (1)", "day (2)"], activities.Select(a => a.Name));
        Assert.Equal([3, 4], activities.Select(a => a.PointCount));
    }

    [Fact]
    public async Task Rejects_non_fit_content()
    {
        var ex = await Assert.ThrowsAsync<ActivityImportException>(() =>
            _importer.ImportAsync(GpxTestData.ToStream(GpxTestData.Track(GpxTestData.Line(Start, 3))), "a.fit", ActivityType.Other));
        Assert.Equal("Not a FIT file.", ex.Message);
    }

    [Fact]
    public async Task Rejects_file_without_positions()
    {
        var fit = new FitTestData().Session(1).ToStream();

        var ex = await Assert.ThrowsAsync<ActivityImportException>(() => _importer.ImportAsync(fit, "a.fit", ActivityType.Other));
        Assert.Equal("Contains no track points.", ex.Message);
    }

    [Fact]
    public async Task Points_outside_the_web_mercator_range_are_ignored()
    {
        var fit = new FitTestData().Points([new GeoPoint(89.99, 0), new GeoPoint(89.99, 20), Start]).ToStream();

        var activity = Assert.Single(await _importer.ImportAsync(fit, "polar.fit", ActivityType.Other));

        Assert.Equal(1, activity.PointCount);
    }

    [Fact]
    public async Task Random_bytes_after_a_valid_header_do_not_throw_unexpected_exceptions_or_hang()
    {
        var random = new Random(42);
        var header = new FitTestData().ToBytes()[..14];
        for (var i = 0; i < 200; i++)
        {
            var body = new byte[random.Next(0, 4000)];
            random.NextBytes(body);
            var watch = Stopwatch.StartNew();
            try
            {
                await _importer.ImportAsync(new MemoryStream([.. header, .. body]), "fuzz.fit", ActivityType.Other);
            }
            catch (ActivityImportException)
            {
                // Expected for most inputs.
            }

            Assert.True(watch.Elapsed < TimeSpan.FromSeconds(1), $"took {watch.Elapsed}");
        }
    }

    [Fact]
    public async Task Import_service_routes_fit_files()
    {
        var service = new ActivityImportService([new GpxActivityImporter(), _importer]);
        var bytes = new FitTestData().Points(GpxTestData.Line(Start, 10)).ToBytes();

        var summary = await service.ImportAsync(
            [new ImportFile("ride.FIT", () => new MemoryStream(bytes))], ActivityType.Other, []);

        Assert.Contains(".fit", service.SupportedExtensions);
        Assert.Single(summary.Imported);
        Assert.Empty(summary.Failures);
    }
}
