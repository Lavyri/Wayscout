namespace Wayscout.Core.Import;

public sealed class ActivityImportException(string message, Exception? innerException = null)
    : Exception(message, innerException);
