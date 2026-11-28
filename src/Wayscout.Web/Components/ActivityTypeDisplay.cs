using Wayscout.Core.Activities;

namespace Wayscout.Web.Components;

/// <summary>User-facing names of activity types. The stored value stays the enum name.</summary>
public static class ActivityTypeDisplay
{
    public static string ToDisplayName(this ActivityType type) => type switch
    {
        ActivityType.Other => "Other (All)",
        _ => type.ToString(),
    };
}
