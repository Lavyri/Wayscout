namespace Wayscout.Core.Heatmap;

/// <summary>Yellow for rarely used paths, getting darker through orange to deep red for the busiest.</summary>
public sealed class YellowToRedColorScale : IHeatColorScale
{
    private static readonly (byte R, byte G, byte B)[] Stops =
    [
        (0xFF, 0xE6, 0x00), // yellow
        (0xFF, 0x98, 0x00), // orange
        (0xE5, 0x2B, 0x00), // red
        (0x9B, 0x00, 0x00), // dark red
    ];

    public string GetColor(int level, int levelCount)
    {
        var t = levelCount <= 1 ? 0 : Math.Clamp((double)level / (levelCount - 1), 0, 1);
        var position = t * (Stops.Length - 1);
        var index = Math.Min((int)position, Stops.Length - 2);
        var local = position - index;

        var (from, to) = (Stops[index], Stops[index + 1]);
        return $"#{Lerp(from.R, to.R, local):x2}{Lerp(from.G, to.G, local):x2}{Lerp(from.B, to.B, local):x2}";
    }

    private static int Lerp(byte from, byte to, double t) => (int)Math.Round(from + (to - from) * t);
}
