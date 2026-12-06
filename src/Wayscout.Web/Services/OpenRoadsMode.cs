namespace Wayscout.Web.Services;

/// <summary>Which untravelled ways of the selected city are drawn in red (and used for route planning).</summary>
public enum OpenRoadsMode
{
    Off,

    /// <summary>"Open ways": every street and path open to pedestrians or bikes, park and forest paths included.</summary>
    Ways,

    /// <summary>"Open roads": only real streets that bikes may use (no paths, tracks or service roads).</summary>
    Roads,
}
