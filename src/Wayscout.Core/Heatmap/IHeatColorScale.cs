namespace Wayscout.Core.Heatmap;

public interface IHeatColorScale
{
    /// <returns>A CSS hex colour (#rrggbb) for the level; 0 is the least travelled.</returns>
    string GetColor(int level, int levelCount);
}
