using Stopwatch = System.Diagnostics.Stopwatch;
using Wayscout.Core.Activities;
using Wayscout.Core.Heatmap;
using Wayscout.Core.Import;

namespace Wayscout.Core.Tests;

/// <summary>Crafted files must not freeze the browser tab (the data is stored, so a freeze would repeat on every load).</summary>
public class AbuseResistanceTests
{
    private readonly GpxActivityImporter _importer = new();

    [Fact]
    public async Task Entity_expansion_bomb_is_rejected_quickly()
    {
        const string gpx = """
            <?xml version="1.0"?>
            <!DOCTYPE gpx [
              <!ENTITY a "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa">
              <!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
              <!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">
              <!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">
              <!ENTITY e "&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;&d;">
            ]>
            <gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>&e;</name><trkseg>
              <trkpt lat="48.1" lon="11.5" /><trkpt lat="48.2" lon="11.5" />
            </trkseg></trk></gpx>
            """;

        var watch = Stopwatch.StartNew();
        await Assert.ThrowsAsync<ActivityImportException>(() =>
            _importer.ImportAsync(GpxTestData.ToStream(gpx), "bomb.gpx", ActivityType.Other));
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(1), $"took {watch.Elapsed}");
    }

    [Fact]
    public async Task External_entities_are_not_resolved()
    {
        var secret = Path.GetTempFileName();
        await File.WriteAllTextAsync(secret, "SECRET");
        try
        {
            var gpx = $"""
                <?xml version="1.0"?>
                <!DOCTYPE gpx [ <!ENTITY x SYSTEM "{new Uri(secret).AbsoluteUri}"> ]>
                <gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>&x;</name><trkseg>
                  <trkpt lat="48.1" lon="11.5" /><trkpt lat="48.2" lon="11.5" />
                </trkseg></trk></gpx>
                """;

            try
            {
                var activities = await _importer.ImportAsync(GpxTestData.ToStream(gpx), "xxe.gpx", ActivityType.Other);
                Assert.DoesNotContain("SECRET", activities[0].Name);
            }
            catch (ActivityImportException)
            {
                // Rejecting the file is fine too.
            }
        }
        finally
        {
            File.Delete(secret);
        }
    }

    [Fact]
    public async Task Points_outside_the_web_mercator_range_are_ignored()
    {
        // Near the poles, Web Mercator distances explode; these points cannot be shown on the map anyway.
        var gpx = GpxTestData.Track([new GeoPoint(89.99, 0), new GeoPoint(89.99, 10), new GeoPoint(48.1, 11.5), new GeoPoint(48.2, 11.5)]);

        var activity = Assert.Single(await _importer.ImportAsync(GpxTestData.ToStream(gpx), "polar.gpx", ActivityType.Other));

        Assert.All(activity.Segments.SelectMany(s => s), p => Assert.InRange(p.Latitude, -85.06, 85.06));
    }

    [Fact]
    public void Heatmap_of_stored_polar_track_stays_fast()
    {
        // Stored data may predate the import check (or be edited in the browser), so the builder guards itself too.
        // 20° of longitude at 89.99° is only ~390 m (so simplification keeps it) but ~2,300 km in Web Mercator.
        var polar = Enumerable.Range(0, 300)
            .Select(i => new GeoPoint(89.99 - i * 0.00001, i % 2 == 0 ? 0 : 20))
            .ToList();
        var activity = new Activity(Guid.NewGuid(), "polar", ActivityType.Other, null, [polar]);

        var watch = Stopwatch.StartNew();
        new HeatmapBuilder(new HeatmapOptions()).Build([activity]);

        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(2), $"took {watch.Elapsed}");
    }
}
