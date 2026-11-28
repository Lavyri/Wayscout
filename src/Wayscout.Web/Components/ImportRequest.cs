using Microsoft.AspNetCore.Components.Forms;
using Wayscout.Core.Activities;

namespace Wayscout.Web.Components;

/// <param name="FallbackType">Type assigned to activities whose file does not state one.</param>
public sealed record ImportRequest(IReadOnlyList<IBrowserFile> Files, ActivityType FallbackType);
