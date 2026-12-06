using Wayscout.Core.Activities;
using Wayscout.Core.Heatmap;

namespace Wayscout.Core.Tests;

public class HeatmapBuilderTests
{
    private readonly HeatmapBuilder _builder = new(new HeatmapOptions(CellSizeMeters: 25, LevelCount: 8));
    private static readonly GeoPoint Start = new(48.137, 11.575);

    [Fact]
    public void Empty_input_gives_empty_heatmap()
    {
        var result = _builder.Build([]);

        Assert.Empty(result.Lines);
        Assert.Equal(0, result.MaxCount);
    }

    [Fact]
    public void Shared_path_is_hotter_than_path_used_once()
    {
        var shared = GpxTestData.Line(Start, 30);
        var detour = GpxTestData.Line(new GeoPoint(48.15, 11.575), 30); // separate street, ~1.4 km north

        var activities = Enumerable.Range(0, 4).Select(_ => Activity(shared)).Append(Activity(detour));
        var result = _builder.Build(activities);

        Assert.Equal(4, result.MaxCount);
        Assert.Equal(7, result.Lines.Where(l => l.Points.Contains(shared[10])).Min(l => l.Level));
        Assert.Equal(0, Assert.Single(result.Lines, l => l.Points.Contains(detour[10])).Level);
    }

    [Fact]
    public void Lines_carry_the_number_of_activities_sharing_them()
    {
        var shared = GpxTestData.Line(Start, 30);
        var detour = GpxTestData.Line(new GeoPoint(48.15, 11.575), 30);

        var activities = Enumerable.Range(0, 4).Select(_ => Activity(shared)).Append(Activity(detour));
        var result = _builder.Build(activities);

        Assert.All(result.Lines.Where(l => l.Points.Contains(shared[10])), l => Assert.Equal(4, l.MinCount));
        Assert.Equal(1, Assert.Single(result.Lines, l => l.Points.Contains(detour[10])).MinCount);
    }

    [Fact]
    public void Same_activity_crossing_a_cell_twice_counts_once()
    {
        var outAndBack = GpxTestData.Line(Start, 20);
        outAndBack.AddRange(Enumerable.Reverse(outAndBack));

        var result = _builder.Build([Activity(outAndBack)]);

        Assert.Equal(1, result.MaxCount);
        Assert.All(result.Lines, l => Assert.Equal(0, l.Level));
    }

    [Fact]
    public void Crossing_paths_do_not_create_a_hot_spot_at_the_junction()
    {
        var eastWest = GpxTestData.Line(Start, 40);
        var northSouth = Enumerable.Range(0, 40)
            .Select(i => new GeoPoint(Start.Latitude - 0.0018 + i * 0.00009, eastWest[20].Longitude))
            .ToList();

        var result = _builder.Build([Activity(eastWest), Activity(northSouth)]);

        Assert.Equal(1, result.MaxCount);
        Assert.All(result.Lines, l => Assert.Equal(0, l.Level));
    }

    [Fact]
    public void Lines_are_ordered_coolest_first_so_hot_paths_draw_on_top()
    {
        var shared = GpxTestData.Line(Start, 30);
        var longer = GpxTestData.Line(Start, 60);

        var result = _builder.Build([Activity(shared), Activity(shared), Activity(longer)]);

        Assert.Equal(result.Lines.OrderBy(l => l.Level).Select(l => l.Level), result.Lines.Select(l => l.Level));
        Assert.True(result.Lines.Count >= 2);
    }

    [Theory]
    [InlineData(1, 10, 0)]
    [InlineData(10, 10, 7)]
    [InlineData(5, 1, 0)]
    public void Levels_use_log_scale_between_one_and_max(int count, int max, int expected) =>
        Assert.Equal(expected, _builder.ToLevel(count, max));

    private static Activity Activity(IReadOnlyList<GeoPoint> points) =>
        new(Guid.NewGuid(), "test", ActivityType.Cycling, null, [points]);
}
