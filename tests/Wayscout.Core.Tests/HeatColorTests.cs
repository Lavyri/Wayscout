using Wayscout.Core.Activities;
using Wayscout.Core.Heatmap;

namespace Wayscout.Core.Tests;

public class HeatColorTests
{
    private const int Levels = 8;
    private readonly DefaultHeatColorPalette _palette = new();

    [Fact]
    public void Combined_scale_is_violet_from_light_to_deep_purple()
    {
        Assert.Equal("#cc5de8", _palette.Combined.GetColor(0, Levels));
        Assert.Equal("#4a0d63", _palette.Combined.GetColor(Levels - 1, Levels));
    }

    [Theory]
    [InlineData(ActivityType.Cycling, "#4dabf7")] // light blue
    [InlineData(ActivityType.Running, "#ff6b6b")] // light red
    [InlineData(ActivityType.Walking, "#f783ac")] // light pink
    [InlineData(ActivityType.Hiking, "#40c057")]  // light green
    public void Type_scales_start_with_a_light_shade_of_their_hue(ActivityType type, string expected) =>
        Assert.Equal(expected, _palette.ForType(type).GetColor(0, Levels));

    public static TheoryData<string> AllScales() =>
        [null!, .. Enum.GetValues<ActivityType>().Select(t => t.ToString())];

    [Theory]
    [MemberData(nameof(AllScales))]
    public void Every_scale_gets_darker_with_every_level(string? type)
    {
        var scale = type is null ? _palette.Combined : _palette.ForType(Enum.Parse<ActivityType>(type));

        var brightness = Enumerable.Range(0, Levels)
            .Select(l => scale.GetColor(l, Levels))
            .Select(c => Convert.ToInt32(c[1..3], 16) + Convert.ToInt32(c[3..5], 16) + Convert.ToInt32(c[5..7], 16))
            .ToList();

        Assert.Equal(brightness.OrderDescending(), brightness);
        Assert.Equal(brightness.Count, brightness.Distinct().Count());
    }

    [Fact]
    public void Gradient_needs_two_colours() =>
        Assert.Throws<ArgumentException>(() => new GradientColorScale("#ffffff"));
}

public class HeatLayerBuilderTests
{
    private static readonly GeoPoint Start = new(48.137, 11.575);
    private readonly DefaultHeatColorPalette _palette = new();
    private readonly HeatLayerBuilder _builder;

    public HeatLayerBuilderTests() =>
        _builder = new HeatLayerBuilder(new HeatmapBuilder(new HeatmapOptions()), _palette);

    [Fact]
    public void Combined_mode_gives_one_layer_counting_all_types_together()
    {
        var layer = Assert.Single(_builder.Build(SharedRoad(), HeatColorMode.Combined));

        Assert.Null(layer.Type);
        Assert.Same(_palette.Combined, layer.Colors);
        Assert.Equal(3, layer.Heatmap.MaxCount);
    }

    [Fact]
    public void Type_mode_gives_one_layer_per_type_with_its_own_counts_and_colours()
    {
        var layers = _builder.Build(SharedRoad(), HeatColorMode.ByActivityType);

        Assert.Equal([ActivityType.Cycling, ActivityType.Running], layers.Select(l => l.Type));
        Assert.Equal([2, 1], layers.Select(l => l.Heatmap.MaxCount));
        Assert.Same(_palette.ForType(ActivityType.Cycling), layers[0].Colors);
        Assert.Same(_palette.ForType(ActivityType.Running), layers[1].Colors);
    }

    // Two rides and one run on the same road.
    private static List<Activity> SharedRoad()
    {
        var road = GpxTestData.Line(Start, 30);
        return
        [
            new(Guid.NewGuid(), "ride 1", ActivityType.Cycling, null, [road]),
            new(Guid.NewGuid(), "run", ActivityType.Running, null, [road]),
            new(Guid.NewGuid(), "ride 2", ActivityType.Cycling, null, [road]),
        ];
    }
}
