using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Import;

/// <summary>
/// Routes each file to the importer for its extension, simplifies the tracks and drops duplicates.
/// </summary>
public sealed class ActivityImportService(IEnumerable<IActivityImporter> importers)
{
    /// <summary>Points closer than this to the previous one are dropped to save storage.</summary>
    public const double MinPointSpacingMeters = 5;

    /// <summary>Jumps longer than this split the track, so pauses are not drawn as straight lines.</summary>
    public const double MaxPointGapMeters = 500;

    private readonly IReadOnlyList<IActivityImporter> _importers = importers.ToList();

    public IReadOnlyCollection<string> SupportedExtensions =>
        _importers.SelectMany(i => i.SupportedExtensions).Distinct(StringComparer.OrdinalIgnoreCase).ToList();

    public async Task<ImportSummary> ImportAsync(
        IEnumerable<ImportFile> files,
        ActivityType fallbackType,
        IEnumerable<Activity> existing,
        CancellationToken cancellationToken = default)
    {
        var knownFingerprints = existing.Select(a => a.Fingerprint).ToHashSet();
        var imported = new List<Activity>();
        var failures = new List<ImportFailure>();
        var duplicates = 0;

        foreach (var file in files)
        {
            var importer = FindImporter(file.Name);
            if (importer is null)
            {
                failures.Add(new ImportFailure(file.Name, "Unsupported file type."));
                continue;
            }

            try
            {
                await using var stream = file.OpenRead();
                foreach (var raw in await importer.ImportAsync(stream, file.Name, fallbackType, cancellationToken))
                {
                    // Fingerprint after simplifying: stored activities are simplified too.
                    var activity = Simplify(raw);
                    if (activity.Segments.Count == 0)
                    {
                        continue;
                    }

                    if (knownFingerprints.Add(activity.Fingerprint))
                    {
                        imported.Add(activity);
                    }
                    else
                    {
                        duplicates++;
                    }
                }
            }
            catch (Exception ex) when (ex is ActivityImportException or IOException)
            {
                failures.Add(new ImportFailure(file.Name, ex.Message));
            }
        }

        return new ImportSummary(imported, duplicates, failures);
    }

    private IActivityImporter? FindImporter(string fileName)
    {
        var extension = Path.GetExtension(fileName);
        return _importers.FirstOrDefault(i =>
            i.SupportedExtensions.Contains(extension, StringComparer.OrdinalIgnoreCase));
    }

    // Quantized to the stored precision, so the activity (and its fingerprint) is the same after a reload.
    private static Activity Simplify(Activity activity) => activity with
    {
        Segments = activity.Segments
            .SelectMany(s => TrackSimplifier.Simplify(s, MinPointSpacingMeters, MaxPointGapMeters))
            .Select(s => (IReadOnlyList<GeoPoint>)s.Select(CoordinateCodec.Quantize).ToList())
            .ToList(),
    };
}
