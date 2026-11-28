using Wayscout.Core.Activities;

namespace Wayscout.Core.Import;

/// <summary>A file chosen by the user. <see cref="OpenRead"/> keeps the core independent of the UI's file API.</summary>
public sealed record ImportFile(string Name, Func<Stream> OpenRead);

public sealed record ImportFailure(string FileName, string Reason);

public sealed record ImportSummary(
    IReadOnlyList<Activity> Imported,
    int DuplicatesSkipped,
    IReadOnlyList<ImportFailure> Failures);
