using System.Buffers.Binary;
using Wayscout.Core.Activities;

namespace Wayscout.Core.Tests;

/// <summary>Writes minimal FIT files (file_id, optional sport/session, records, events).</summary>
internal sealed class FitTestData
{
    public static readonly DateTimeOffset DefaultStart = new(2026, 5, 1, 7, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset FitEpoch = new(1989, 12, 31, 0, 0, 0, TimeSpan.Zero);

    private readonly List<byte> _records = [];
    private readonly bool _bigEndian;

    public FitTestData(bool bigEndian = false)
    {
        _bigEndian = bigEndian;
        // Local 0: file_id (type, time_created). Local 1: record (timestamp, lat, lon).
        Define(0, 0, [(0, 1, 0x00), (4, 4, 0x86)]);
        Message(0, [4], U32(ToFit(DefaultStart)));
        Define(1, 20, [(253, 4, 0x86), (0, 4, 0x85), (1, 4, 0x85)]);
        // Local 2: event (event, event_type). Local 3: session (start_time, sport).
        Define(2, 21, [(0, 1, 0x00), (1, 1, 0x00)]);
        Define(3, 18, [(2, 4, 0x86), (5, 1, 0x00)]);
    }

    public static uint ToFit(DateTimeOffset time) => (uint)(time - FitEpoch).TotalSeconds;

    public FitTestData Points(IEnumerable<GeoPoint> points, DateTimeOffset? start = null)
    {
        var time = start ?? DefaultStart;
        foreach (var p in points)
        {
            Point(p, time);
            time = time.AddSeconds(5);
        }

        return this;
    }

    public FitTestData Point(GeoPoint p, DateTimeOffset time)
    {
        Message(1, U32(ToFit(time)), U32((uint)ToSemicircles(p.Latitude)), U32((uint)ToSemicircles(p.Longitude)));
        return this;
    }

    public FitTestData InvalidPoint(DateTimeOffset time)
    {
        Message(1, U32(ToFit(time)), U32(int.MaxValue), U32(int.MaxValue));
        return this;
    }

    public FitTestData TimerStop()
    {
        Message(2, [0], [4]);
        return this;
    }

    public FitTestData Session(byte sport, DateTimeOffset? start = null)
    {
        Message(3, U32(ToFit(start ?? DefaultStart)), [sport]);
        return this;
    }

    public byte[] ToBytes()
    {
        var header = new byte[14];
        header[0] = 14;
        header[1] = 0x20;
        BinaryPrimitives.WriteUInt16LittleEndian(header.AsSpan(2), 2132);
        BinaryPrimitives.WriteUInt32LittleEndian(header.AsSpan(4), (uint)_records.Count);
        ".FIT"u8.CopyTo(header.AsSpan(8));
        return [.. header, .. _records, 0, 0]; // CRCs left at 0: the importer does not check them.
    }

    public Stream ToStream() => new MemoryStream(ToBytes());

    private static int ToSemicircles(double degrees) => (int)Math.Round(degrees * (2147483648.0 / 180));

    private void Define(byte local, ushort global, (byte Number, byte Size, byte BaseType)[] fields)
    {
        _records.Add((byte)(0x40 | local));
        _records.Add(0);
        _records.Add(_bigEndian ? (byte)1 : (byte)0);
        var g = new byte[2];
        if (_bigEndian) BinaryPrimitives.WriteUInt16BigEndian(g, global);
        else BinaryPrimitives.WriteUInt16LittleEndian(g, global);
        _records.AddRange(g);
        _records.Add((byte)fields.Length);
        foreach (var (number, size, baseType) in fields)
        {
            _records.AddRange([number, size, baseType]);
        }
    }

    private void Message(byte local, params byte[][] fields)
    {
        _records.Add(local);
        foreach (var f in fields)
        {
            _records.AddRange(f);
        }
    }

    private byte[] U32(uint value)
    {
        var b = new byte[4];
        if (_bigEndian) BinaryPrimitives.WriteUInt32BigEndian(b, value);
        else BinaryPrimitives.WriteUInt32LittleEndian(b, value);
        return b;
    }

    private byte[] U32(int value) => U32((uint)value);
}
