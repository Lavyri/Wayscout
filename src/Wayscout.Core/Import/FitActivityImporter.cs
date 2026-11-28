using System.Buffers.Binary;
using Wayscout.Core.Activities;
using Wayscout.Core.Geo;

namespace Wayscout.Core.Import;

/// <summary>
/// Reads Garmin FIT activity and course files (binary). Each FIT file in the stream becomes one activity;
/// chained FIT files (several files appended to each other) give several activities.
/// </summary>
/// <remarks>
/// Only the messages needed here are decoded: record (positions, timestamps), event (timer stop -> new segment),
/// session/sport (activity type) and file_id (creation time). CRCs are not checked and truncated files are read
/// up to the last complete message, since devices that ran out of battery often leave such files.
/// </remarks>
public sealed class FitActivityImporter : IActivityImporter
{
    private const int FileIdMessage = 0;
    private const int SportMessage = 12;
    private const int SessionMessage = 18;
    private const int RecordMessage = 20;
    private const int EventMessage = 21;
    private const byte TimestampField = 253;

    // FIT timestamps count seconds since 1989-12-31 00:00:00 UTC.
    private static readonly DateTimeOffset FitEpoch = new(1989, 12, 31, 0, 0, 0, TimeSpan.Zero);
    private const double DegreesPerSemicircle = 180.0 / 2147483648.0;

    public IReadOnlyCollection<string> SupportedExtensions { get; } = [".fit"];

    public async Task<IReadOnlyList<Activity>> ImportAsync(
        Stream content, string fileName, ActivityType fallbackType, CancellationToken cancellationToken = default)
    {
        // Blazor's browser file stream only supports async reads, so the file is buffered first.
        using var buffer = new MemoryStream();
        await content.CopyToAsync(buffer, cancellationToken);
        if (!buffer.TryGetBuffer(out var segment))
        {
            segment = buffer.ToArray();
        }

        var data = segment.AsMemory();
        var parsed = new List<ParsedFile>();
        var offset = 0;
        while (data.Length - offset >= 12)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!TryParseFile(data.Span[offset..], out var file, out var consumed))
            {
                if (parsed.Count == 0)
                {
                    throw new ActivityImportException("Not a FIT file.");
                }

                break; // Trailing bytes after a valid file are ignored.
            }

            parsed.Add(file);
            offset += consumed;
        }

        if (parsed.Count == 0)
        {
            throw new ActivityImportException("Not a FIT file.");
        }

        var baseName = Path.GetFileNameWithoutExtension(fileName);
        var withPoints = parsed.Where(f => f.Segments.Count > 0).ToList();
        var activities = withPoints
            .Select((file, i) => new Activity(
                Guid.NewGuid(),
                withPoints.Count == 1 ? baseName : $"{baseName} ({i + 1})",
                file.Type ?? fallbackType,
                file.FirstPointTime ?? file.SessionStart ?? file.Created,
                file.Segments))
            .ToList();

        if (activities.Count == 0)
        {
            throw new ActivityImportException("Contains no track points.");
        }

        return activities;
    }

    /// <returns><c>false</c> when <paramref name="data"/> does not start with a FIT header.</returns>
    private static bool TryParseFile(ReadOnlySpan<byte> data, out ParsedFile file, out int consumed)
    {
        file = new ParsedFile();
        consumed = 0;

        int headerSize = data[0];
        if (headerSize < 12 || headerSize > data.Length || !data[8..12].SequenceEqual(".FIT"u8))
        {
            return false;
        }

        // A data size of 0 (header not finalised) or beyond the end (truncated file): read what is there.
        var dataSize = BinaryPrimitives.ReadUInt32LittleEndian(data[4..8]);
        var available = data.Length - headerSize;
        var end = dataSize == 0 || dataSize > available ? data.Length : headerSize + (int)dataSize;
        consumed = Math.Min(data.Length, end + 2); // + file CRC

        new FileReader(file).Read(data[headerSize..end]);
        file.CloseSegment();
        return true;
    }

    private sealed class ParsedFile
    {
        private List<GeoPoint> _current = [];

        public List<IReadOnlyList<GeoPoint>> Segments { get; } = [];
        public ActivityType? Type { get; set; }
        public DateTimeOffset? Created { get; set; }
        public DateTimeOffset? SessionStart { get; set; }
        public DateTimeOffset? FirstPointTime { get; set; }

        public void AddPoint(GeoPoint point, DateTimeOffset? time)
        {
            _current.Add(point);
            FirstPointTime ??= time;
        }

        public void CloseSegment()
        {
            if (_current.Count > 0)
            {
                Segments.Add(_current);
                _current = [];
            }
        }
    }

    private readonly record struct FieldDefinition(byte Number, byte Size);

    private sealed class MessageDefinition(int globalNumber, bool bigEndian, FieldDefinition[] fields, int developerBytes)
    {
        public int GlobalNumber { get; } = globalNumber;
        public bool BigEndian { get; } = bigEndian;
        public FieldDefinition[] Fields { get; } = fields;
        public int Size { get; } = fields.Sum(f => f.Size) + developerBytes;
    }

    private sealed class FileReader(ParsedFile file)
    {
        private readonly MessageDefinition?[] _definitions = new MessageDefinition?[16];
        private uint? _lastTimestamp;

        public void Read(ReadOnlySpan<byte> records)
        {
            var pos = 0;
            while (pos < records.Length)
            {
                var header = records[pos++];
                int localType;
                uint? compressedTime = null;

                if ((header & 0x80) != 0)
                {
                    // Compressed timestamp header: 5-bit offset relative to the last full timestamp.
                    localType = (header >> 5) & 0x03;
                    if (_lastTimestamp is { } last)
                    {
                        var offset = (uint)(header & 0x1F);
                        var time = (last & ~0x1Fu) | offset;
                        compressedTime = offset >= (last & 0x1F) ? time : time + 0x20;
                        _lastTimestamp = compressedTime;
                    }
                }
                else if ((header & 0x40) != 0)
                {
                    if (!TryReadDefinition(records[pos..], (header & 0x20) != 0, out var definition, out var size))
                    {
                        return; // Truncated.
                    }

                    _definitions[header & 0x0F] = definition;
                    pos += size;
                    continue;
                }
                else
                {
                    localType = header & 0x0F;
                }

                var message = _definitions[localType];
                if (message is null)
                {
                    // Data without a definition: the rest cannot be decoded. Keep what was read so far.
                    return;
                }

                if (records.Length - pos < message.Size)
                {
                    return; // Truncated.
                }

                ReadMessage(message, records.Slice(pos, message.Size), compressedTime);
                pos += message.Size;
            }
        }

        private static bool TryReadDefinition(
            ReadOnlySpan<byte> data, bool hasDeveloperFields, out MessageDefinition? definition, out int size)
        {
            definition = null;
            size = 0;
            if (data.Length < 5)
            {
                return false;
            }

            var bigEndian = data[1] == 1;
            var global = bigEndian
                ? BinaryPrimitives.ReadUInt16BigEndian(data[2..4])
                : BinaryPrimitives.ReadUInt16LittleEndian(data[2..4]);
            int fieldCount = data[4];
            size = 5 + fieldCount * 3;
            if (data.Length < size + (hasDeveloperFields ? 1 : 0))
            {
                return false;
            }

            var fields = new FieldDefinition[fieldCount];
            for (var i = 0; i < fieldCount; i++)
            {
                fields[i] = new FieldDefinition(data[5 + i * 3], data[6 + i * 3]);
            }

            var developerBytes = 0;
            if (hasDeveloperFields)
            {
                int developerCount = data[size];
                size += 1 + developerCount * 3;
                if (data.Length < size)
                {
                    return false;
                }

                for (var i = 0; i < developerCount; i++)
                {
                    developerBytes += data[size - developerCount * 3 + i * 3 + 1];
                }
            }

            definition = new MessageDefinition(global, bigEndian, fields, developerBytes);
            return true;
        }

        private void ReadMessage(MessageDefinition message, ReadOnlySpan<byte> data, uint? compressedTime)
        {
            int? lat = null, lon = null;
            uint? timestamp = compressedTime, time2 = null, time4 = null;
            byte? byte0 = null, byte1 = null, byte5 = null;

            var pos = 0;
            foreach (var field in message.Fields)
            {
                var value = data.Slice(pos, field.Size);
                pos += field.Size;

                switch (field.Number)
                {
                    case TimestampField when field.Size == 4:
                        timestamp = ReadUInt32(value, message.BigEndian);
                        _lastTimestamp = timestamp;
                        break;
                    case 0 when field.Size == 4:
                        lat = (int)ReadUInt32(value, message.BigEndian);
                        break;
                    case 1 when field.Size == 4:
                        lon = (int)ReadUInt32(value, message.BigEndian);
                        break;
                    case 2 when field.Size == 4:
                        time2 = ReadUInt32(value, message.BigEndian);
                        break;
                    case 4 when field.Size == 4:
                        time4 = ReadUInt32(value, message.BigEndian);
                        break;
                }

                if (field.Size >= 1)
                {
                    switch (field.Number)
                    {
                        case 0: byte0 = value[0]; break;
                        case 1: byte1 = value[0]; break;
                        case 5: byte5 = value[0]; break;
                    }
                }
            }

            switch (message.GlobalNumber)
            {
                case RecordMessage when lat is { } la && lon is { } lo && la != int.MaxValue && lo != int.MaxValue:
                    var point = new GeoPoint(la * DegreesPerSemicircle, lo * DegreesPerSemicircle);
                    if (GeoMath.IsOnMap(point))
                    {
                        file.AddPoint(point, ToTime(timestamp));
                    }

                    break;
                case EventMessage when byte0 == 0 && byte1 is 1 or 4: // timer stop / stop_all
                    file.CloseSegment();
                    break;
                case SessionMessage:
                    file.SessionStart ??= ToTime(time2);
                    file.Type ??= MapSport(byte5);
                    break;
                case SportMessage:
                    file.Type ??= MapSport(byte0);
                    break;
                case FileIdMessage:
                    file.Created ??= ToTime(time4);
                    break;
            }
        }

        private static uint ReadUInt32(ReadOnlySpan<byte> value, bool bigEndian) =>
            bigEndian ? BinaryPrimitives.ReadUInt32BigEndian(value) : BinaryPrimitives.ReadUInt32LittleEndian(value);

        // 0xFFFFFFFF is FIT's "invalid"; values below 0x10000000 are relative (device uptime), not dates.
        private static DateTimeOffset? ToTime(uint? value) =>
            value is { } v and >= 0x10000000 and not uint.MaxValue ? FitEpoch.AddSeconds(v) : null;

        // FIT profile "sport" enum; everything else uses the fallback type.
        private static ActivityType? MapSport(byte? sport) => sport switch
        {
            1 => ActivityType.Running,
            2 or 21 => ActivityType.Cycling, // cycling, e_biking
            11 => ActivityType.Walking,
            17 => ActivityType.Hiking,
            _ => null,
        };
    }
}
