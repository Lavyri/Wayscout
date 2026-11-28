using Microsoft.AspNetCore.Components.Web;
using Microsoft.AspNetCore.Components.WebAssembly.Hosting;
using Wayscout.Core.Activities;
using Wayscout.Core.Heatmap;
using Wayscout.Core.Import;
using Wayscout.Web;
using Wayscout.Web.Services;

var builder = WebAssemblyHostBuilder.CreateDefault(args);
builder.RootComponents.Add<App>("#app");
builder.RootComponents.Add<HeadOutlet>("head::after");

// Import: register one IActivityImporter per supported file format.
builder.Services.AddSingleton<IActivityImporter, GpxActivityImporter>();
builder.Services.AddSingleton<IActivityImporter, FitActivityImporter>();
builder.Services.AddSingleton<ActivityImportService>();

// Heatmap
builder.Services.AddSingleton(new HeatmapOptions());
builder.Services.AddSingleton<IHeatmapBuilder, HeatmapBuilder>();
builder.Services.AddSingleton<IHeatColorPalette, DefaultHeatColorPalette>();
builder.Services.AddSingleton<HeatLayerBuilder>();

// Browser integration
builder.Services.AddScoped<IActivityRepository, IndexedDbActivityRepository>();
builder.Services.AddScoped<IMapView, LeafletMapView>();

await builder.Build().RunAsync();
