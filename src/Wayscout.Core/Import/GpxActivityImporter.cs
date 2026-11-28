using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Import;

/// <summary>Reads GPX 1.0 and 1.1 files. Every &lt;trk&gt; becomes one activity.</summary>
public sealed class GpxActivityImporter : IActivityImporter
{
    public IReadOnlyCollection<string> SupportedExtensions { get; } = [".gpx"];

    public async Task<IReadOnlyList<Activity>> ImportAsync(
        Stream content, string fileName, ActivityType fallbackType, CancellationToken cancellationToken = default)
    {
        XDocument document;
        try
        {
            // GPX never needs a DTD: ignoring it rules out entity bombs and external entities explicitly,
            // instead of relying on framework defaults.
            using var reader = XmlReader.Create(content, new XmlReaderSettings
            {
                Async = true,
                DtdProcessing = DtdProcessing.Ignore,
                XmlResolver = null,
            });
            document = await XDocument.LoadAsync(reader, LoadOptions.None, cancellationToken);
        }
        catch (XmlException ex)
        {
            // ex.Message is not used: Blazor WebAssembly strips framework resource strings, leaving only keys.
            throw new ActivityImportException($"Not a valid GPX file (XML error at line {ex.LineNumber}).", ex);
        }

        var root = document.Root;
        if (root is null || root.Name.LocalName != "gpx")
        {
            throw new ActivityImportException("Not a GPX file.");
        }

        var documentName = Child(Child(root, "metadata"), "name")?.Value ?? Path.GetFileNameWithoutExtension(fileName);
        var tracks = Children(root, "trk").ToList();

        var activities = new List<Activity>();
        foreach (var track in tracks)
        {
            var segments = Children(track, "trkseg")
                .Select(segment => (IReadOnlyList<GeoPoint>)ParsePoints(segment).ToList())
                .Where(points => points.Count > 0)
                .ToList();

            if (segments.Count == 0)
            {
                continue;
            }

            var name = Child(track, "name")?.Value;
            if (string.IsNullOrWhiteSpace(name))
            {
                name = tracks.Count == 1 ? documentName : $"{documentName} ({activities.Count + 1})";
            }

            activities.Add(new Activity(
                Guid.NewGuid(),
                name.Trim(),
                ActivityTypeParser.Parse(Child(track, "type")?.Value) ?? fallbackType,
                FindStartTime(track) ?? ParseTime(Child(Child(root, "metadata"), "time")?.Value),
                segments));
        }

        if (activities.Count == 0)
        {
            throw new ActivityImportException("Contains no track points.");
        }

        return activities;
    }

    private static IEnumerable<GeoPoint> ParsePoints(XElement segment)
    {
        foreach (var point in Children(segment, "trkpt"))
        {
            if (TryParseDouble(point.Attribute("lat")?.Value, out var lat) &&
                TryParseDouble(point.Attribute("lon")?.Value, out var lon) &&
                GeoMath.IsOnMap(new GeoPoint(lat, lon)))
            {
                yield return new GeoPoint(lat, lon);
            }
        }
    }

    private static DateTimeOffset? FindStartTime(XElement track) =>
        track.Descendants()
            .Where(e => e.Name.LocalName == "trkpt")
            .Select(p => ParseTime(Child(p, "time")?.Value))
            .FirstOrDefault(t => t is not null);

    private static DateTimeOffset? ParseTime(string? value) =>
        DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var time)
            ? time
            : null;

    private static bool TryParseDouble(string? value, out double result) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out result);

    // GPX 1.0 and 1.1 use different namespaces, so elements are matched by local name.
    private static XElement? Child(XElement? parent, string localName) =>
        parent?.Elements().FirstOrDefault(e => e.Name.LocalName == localName);

    private static IEnumerable<XElement> Children(XElement parent, string localName) =>
        parent.Elements().Where(e => e.Name.LocalName == localName);
}
