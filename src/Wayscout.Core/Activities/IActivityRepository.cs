namespace Wayscout.Core.Activities;

/// <summary>Persists activities. The web app stores them in the browser (IndexedDB), so no login is needed.</summary>
public interface IActivityRepository
{
    Task<IReadOnlyList<Activity>> GetAllAsync();

    Task AddAsync(IReadOnlyCollection<Activity> activities);

    Task ClearAsync();
}
