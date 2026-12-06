namespace Wayscout.Core.Activities;

/// <summary>Persists activities. The web app stores them in the browser (IndexedDB), so no login is needed.</summary>
public interface IActivityRepository
{
    Task<IReadOnlyList<Activity>> GetAllAsync();

    Task AddAsync(IReadOnlyCollection<Activity> activities);

    /// <summary>Deletes all activities (and forgets the last imported one).</summary>
    Task ClearAsync();

    /// <summary>Id of the most recently imported activity, or <c>null</c> if none is remembered.</summary>
    Task<Guid?> GetLastImportedIdAsync();

    Task SetLastImportedIdAsync(Guid? id);
}
