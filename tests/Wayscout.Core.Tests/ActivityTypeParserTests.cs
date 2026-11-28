using Wayscout.Core.Activities;
using Wayscout.Core.Import;

namespace Wayscout.Core.Tests;

public class ActivityTypeParserTests
{
    [Theory]
    [InlineData("cycling", ActivityType.Cycling)]
    [InlineData("Ride", ActivityType.Cycling)]
    [InlineData("mountain_biking", ActivityType.Cycling)]
    [InlineData("1", ActivityType.Cycling)]
    [InlineData("running", ActivityType.Running)]
    [InlineData("trail_running", ActivityType.Running)]
    [InlineData("9", ActivityType.Running)]
    [InlineData("Walking", ActivityType.Walking)]
    [InlineData("hiking", ActivityType.Hiking)]
    public void Maps_known_values(string value, ActivityType expected) =>
        Assert.Equal(expected, ActivityTypeParser.Parse(value));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("kayaking")]
    public void Returns_null_for_unknown_values(string? value) =>
        Assert.Null(ActivityTypeParser.Parse(value));
}
