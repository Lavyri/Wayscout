using Wayscout.Core.Activities;

namespace Wayscout.Core.Heatmap;

public interface IHeatmapBuilder
{
    HeatmapResult Build(IEnumerable<Activity> activities);
}
