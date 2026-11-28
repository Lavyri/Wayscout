namespace Wayscout.Core.Activities;

/// <summary>Sport type used for filtering. Add new values here; parsing lives in <see cref="Import.ActivityTypeParser"/>.</summary>
public enum ActivityType
{
    Cycling,
    Running,
    Walking,
    Hiking,
    Other,
}
