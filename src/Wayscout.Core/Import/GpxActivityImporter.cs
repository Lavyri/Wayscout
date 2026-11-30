using System.Globalization;
using System.Text;
using System.Xml;
using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Import;

/// <summary>Reads GPX 1.0 and 1.1 files. Every &lt;trk&gt; becomes one activity.</summary>
/// <remarks>
/// Streams through the file with an <see cref="XmlReader"/> instead of loading an XDocument: no element tree is
/// built, which matters in the browser, where .NET runs interpreted (several times faster for typical files).
/// Elements are matched by local name, because GPX 1.0 and 1.1 use different namespaces.
/// </remarks>
public sealed class GpxActivityImporter : IActivityImporter
{
    // GPX never needs a DTD: ignoring it rules out entity bombs and external entities explicitly,
    // instead of relying on framework defaults.
    private static readonly XmlReaderSettings Settings = new()
    {
        DtdProcessing = DtdProcessing.Ignore,
        XmlResolver = null,
        IgnoreWhitespace = true,
        IgnoreComments = true,
        IgnoreProcessingInstructions = true,
    };

    public IReadOnlyCollection<string> SupportedExtensions { get; } = [".gpx"];

    public async Task<IReadOnlyList<Activity>> ImportAsync(
        Stream content, string fileName, ActivityType fallbackType, CancellationToken cancellationToken = default)
    {
        // Blazor's browser file stream only supports async reads, and XmlReader's async API costs a task per node:
        // buffer the file once, then parse synchronously.
        using var buffer = new MemoryStream();
        await content.CopyToAsync(buffer, cancellationToken);
        buffer.Position = 0;

        GpxDocument document;
        try
        {
            using var reader = XmlReader.Create(buffer, Settings);
            document = ReadDocument(reader, cancellationToken);
        }
        catch (XmlException ex)
        {
            // ex.Message is not used: Blazor WebAssembly strips framework resource strings, leaving only keys.
            throw new ActivityImportException($"Not a valid GPX file (XML error at line {ex.LineNumber}).", ex);
        }

        var documentName = string.IsNullOrWhiteSpace(document.Name)
            ? Path.GetFileNameWithoutExtension(fileName)
            : document.Name.Trim();
        var activities = new List<Activity>();

        foreach (var track in document.Tracks)
        {
            if (track.Segments.Count == 0)
            {
                continue;
            }

            var name = string.IsNullOrWhiteSpace(track.Name)
                ? document.TrackCount == 1 ? documentName : $"{documentName} ({activities.Count + 1})"
                : track.Name.Trim();

            activities.Add(new Activity(
                Guid.NewGuid(),
                name,
                ActivityTypeParser.Parse(track.Type) ?? fallbackType,
                track.StartTime ?? ParseTime(document.Time),
                track.Segments));
        }

        if (activities.Count == 0)
        {
            throw new ActivityImportException("Contains no track points.");
        }

        return activities;
    }

    private static GpxDocument ReadDocument(XmlReader reader, CancellationToken cancellationToken)
    {
        if (reader.MoveToContent() != XmlNodeType.Element || reader.LocalName != "gpx")
        {
            throw new ActivityImportException("Not a GPX file.");
        }

        var document = new GpxDocument();
        foreach (var child in Children(reader))
        {
            switch (child)
            {
                case "metadata":
                    ReadMetadata(reader, document);
                    break;
                case "trk":
                    cancellationToken.ThrowIfCancellationRequested();
                    document.TrackCount++;
                    document.Tracks.Add(ReadTrack(reader));
                    break;
                default:
                    reader.Skip();
                    break;
            }
        }

        return document;
    }

    private static void ReadMetadata(XmlReader reader, GpxDocument document)
    {
        foreach (var child in Children(reader))
        {
            switch (child)
            {
                case "name" when document.Name is null:
                    document.Name = ReadText(reader);
                    break;
                case "time" when document.Time is null:
                    document.Time = ReadText(reader);
                    break;
                default:
                    reader.Skip();
                    break;
            }
        }
    }

    private static GpxTrack ReadTrack(XmlReader reader)
    {
        var track = new GpxTrack();
        foreach (var child in Children(reader))
        {
            switch (child)
            {
                case "name" when track.Name is null:
                    track.Name = ReadText(reader);
                    break;
                case "type" when track.Type is null:
                    track.Type = ReadText(reader);
                    break;
                case "trkseg":
                    var points = ReadSegment(reader, track);
                    if (points.Count > 0)
                    {
                        track.Segments.Add(points);
                    }

                    break;
                default:
                    reader.Skip();
                    break;
            }
        }

        return track;
    }

    private static List<GeoPoint> ReadSegment(XmlReader reader, GpxTrack track)
    {
        var points = new List<GeoPoint>();
        foreach (var child in Children(reader))
        {
            if (child != "trkpt")
            {
                reader.Skip();
                continue;
            }

            if (TryParseDouble(reader.GetAttribute("lat"), out var lat) &&
                TryParseDouble(reader.GetAttribute("lon"), out var lon) &&
                GeoMath.IsOnMap(new GeoPoint(lat, lon)))
            {
                points.Add(new GeoPoint(lat, lon));
            }

            // Only the start time is needed: once found, the rest of each point is skipped unread.
            if (track.StartTime is null)
            {
                track.StartTime = ReadPointTime(reader);
            }
            else
            {
                reader.Skip();
            }
        }

        return points;
    }

    // The point's first <time>, if it parses (points without coordinates still count, as they did before).
    private static DateTimeOffset? ReadPointTime(XmlReader reader)
    {
        string? time = null;
        foreach (var child in Children(reader))
        {
            if (child == "time" && time is null)
            {
                time = ReadText(reader);
            }
            else
            {
                reader.Skip();
            }
        }

        return ParseTime(time);
    }

    /// <summary>
    /// Enumerates the child elements of the element the reader is on, yielding each child's local name with the
    /// reader on its start tag. The caller must consume every child (read it or <see cref="XmlReader.Skip"/>).
    /// Afterwards the reader is past the parent's end tag.
    /// </summary>
    private static IEnumerable<string> Children(XmlReader reader)
    {
        if (reader.IsEmptyElement)
        {
            reader.Read();
            yield break;
        }

        var depth = reader.Depth;
        reader.Read();
        while (!reader.EOF && reader.Depth > depth)
        {
            if (reader.NodeType == XmlNodeType.Element)
            {
                yield return reader.LocalName;
            }
            else
            {
                reader.Read();
            }
        }

        reader.Read(); // the parent's end tag
    }

    /// <summary>All text inside the element (like XElement.Value); moves the reader past it.</summary>
    private static string ReadText(XmlReader reader)
    {
        string? single = null;
        StringBuilder? many = null;

        foreach (var _ in Descendants(reader))
        {
            if (reader.NodeType is XmlNodeType.Text or XmlNodeType.CDATA or XmlNodeType.SignificantWhitespace)
            {
                if (single is null)
                {
                    single = reader.Value;
                }
                else
                {
                    (many ??= new StringBuilder(single)).Append(reader.Value);
                }
            }
        }

        return many?.ToString() ?? single ?? "";
    }

    // Every node inside the current element, then past its end tag.
    private static IEnumerable<XmlNodeType> Descendants(XmlReader reader)
    {
        if (reader.IsEmptyElement)
        {
            reader.Read();
            yield break;
        }

        var depth = reader.Depth;
        reader.Read();
        while (!reader.EOF && reader.Depth > depth)
        {
            yield return reader.NodeType;
            reader.Read();
        }

        reader.Read();
    }

    private static DateTimeOffset? ParseTime(string? value) =>
        DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var time)
            ? time
            : null;

    private static bool TryParseDouble(string? value, out double result) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out result);

    private sealed class GpxDocument
    {
        public string? Name { get; set; }
        public string? Time { get; set; }
        public int TrackCount { get; set; }
        public List<GpxTrack> Tracks { get; } = [];
    }

    private sealed class GpxTrack
    {
        public string? Name { get; set; }
        public string? Type { get; set; }
        public DateTimeOffset? StartTime { get; set; }
        public List<IReadOnlyList<GeoPoint>> Segments { get; } = [];
    }
}
