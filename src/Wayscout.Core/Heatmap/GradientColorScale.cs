using System.Globalization;

namespace Wayscout.Core.Heatmap;

/// <summary>Interpolates linearly between colour stops; level 0 gets the first stop, the top level the last.</summary>
public sealed class GradientColorScale : IHeatColorScale
{
    private readonly (byte R, byte G, byte B)[] _stops;

    /// <param name="hexStops">At least two colours as #rrggbb, from least to most travelled.</param>
    public GradientColorScale(params string[] hexStops)
    {
        if (hexStops.Length < 2)
        {
            throw new ArgumentException("A gradient needs at least two colours.", nameof(hexStops));
        }

        _stops = hexStops.Select(ParseHex).ToArray();
    }

    public string GetColor(int level, int levelCount)
    {
        var t = levelCount <= 1 ? 0 : Math.Clamp((double)level / (levelCount - 1), 0, 1);
        var position = t * (_stops.Length - 1);
        var index = Math.Min((int)position, _stops.Length - 2);
        var local = position - index;

        var (from, to) = (_stops[index], _stops[index + 1]);
        return $"#{Lerp(from.R, to.R, local):x2}{Lerp(from.G, to.G, local):x2}{Lerp(from.B, to.B, local):x2}";
    }

    private static int Lerp(byte from, byte to, double t) => (int)Math.Round(from + (to - from) * t);

    private static (byte, byte, byte) ParseHex(string hex)
    {
        var value = int.Parse(hex.TrimStart('#'), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        return ((byte)(value >> 16), (byte)(value >> 8), (byte)value);
    }
}
