using Wayscout.Core.Activities;

namespace Wayscout.Core.Import;

/// <summary>
/// Parses one file format into activities. Support for a new format (FIT, TCX, ...) is added by
/// implementing this interface and registering it; nothing else has to change.
/// </summary>
public interface IActivityImporter
{
    /// <summary>File extensions this importer handles, including the dot (e.g. ".gpx").</summary>
    IReadOnlyCollection<string> SupportedExtensions { get; }

    /// <param name="fallbackType">Type used when the file does not state one.</param>
    /// <exception cref="ActivityImportException">The file content is invalid.</exception>
    Task<IReadOnlyList<Activity>> ImportAsync(
        Stream content, string fileName, ActivityType fallbackType, CancellationToken cancellationToken = default);
}
