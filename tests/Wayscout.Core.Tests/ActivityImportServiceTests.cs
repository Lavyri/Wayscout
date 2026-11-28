using Wayscout.Core.Activities;
using Wayscout.Core.Heatmap;
using Wayscout.Core.Import;

namespace Wayscout.Core.Tests;

public class ActivityImportServiceTests
{
    private readonly ActivityImportService _service = new([new GpxActivityImporter()]);
    private static readonly GeoPoint Start = new(48.137, 11.575);

    [Fact]
    public async Task Imports_supported_files_and_reports_unsupported_ones()
    {
        var gpx = GpxTestData.Track(GpxTestData.Line(Start, 10));

        var summary = await _service.ImportAsync(
            [File("ride.GPX", gpx), File("notes.txt", "hello")], ActivityType.Other, []);

        Assert.Single(summary.Imported);
        Assert.Equal("notes.txt", Assert.Single(summary.Failures).FileName);
    }

    [Fact]
    public async Task Skips_activities_that_were_already_imported()
    {
        // 1 m spacing: simplification drops points, so the check must compare simplified tracks.
        var gpx = GpxTestData.Track(GpxTestData.Line(Start, 50, spacingMeters: 1));
        var first = await _service.ImportAsync([File("a.gpx", gpx)], ActivityType.Other, []);

        var again = await _service.ImportAsync(
            [File("a.gpx", gpx), File("a copy.gpx", gpx)], ActivityType.Other, first.Imported);

        Assert.Empty(again.Imported);
        Assert.Equal(2, again.DuplicatesSkipped);
    }

    [Fact]
    public async Task Collects_parse_errors_per_file_without_stopping()
    {
        var gpx = GpxTestData.Track(GpxTestData.Line(Start, 10));

        var summary = await _service.ImportAsync(
            [File("broken.gpx", "<gpx"), File("ok.gpx", gpx)], ActivityType.Other, []);

        Assert.Single(summary.Imported);
        Assert.Equal("broken.gpx", Assert.Single(summary.Failures).FileName);
    }

    [Fact]
    public void Exposes_extensions_of_registered_importers() =>
        Assert.Equal([".gpx"], _service.SupportedExtensions);

    private static ImportFile File(string name, string content) => new(name, () => GpxTestData.ToStream(content));
}

public class YellowToRedColorScaleTests
{
    private readonly YellowToRedColorScale _scale = new();

    [Fact]
    public void Starts_yellow_and_ends_dark_red()
    {
        Assert.Equal("#ffe600", _scale.GetColor(0, 8));
        Assert.Equal("#9b0000", _scale.GetColor(7, 8));
    }

    [Fact]
    public void Gets_darker_with_every_level()
    {
        var brightness = Enumerable.Range(0, 8)
            .Select(l => _scale.GetColor(l, 8))
            .Select(c => Convert.ToInt32(c[1..3], 16) + Convert.ToInt32(c[3..5], 16) + Convert.ToInt32(c[5..7], 16))
            .ToList();

        Assert.Equal(brightness.OrderDescending(), brightness);
        Assert.Equal(brightness.Count, brightness.Distinct().Count());
    }
}
