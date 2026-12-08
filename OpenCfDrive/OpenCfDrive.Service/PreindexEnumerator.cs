using System.Text;
using System.Text.Json;

namespace OpenCfDrive.Service;

/// <summary>
/// Lightweight helper mode (<c>OpenCfDrive.Service.exe --preindex-enum</c>) that
/// does NOT call CfConnectSyncRoot. Because Windows cldflt suppresses
/// FETCH_PLACEHOLDERS for the sync provider's own process, enumerating
/// directories from this helper triggers genuine FETCH_PLACEHOLDERS callbacks
/// in the parent service so cldflt populates placeholders atomically without
/// corrupting reparse metadata.
/// </summary>
internal static class PreindexEnumerator
{
    private sealed record EnumResult(int Files, List<string> Dirs, string? Error);

    public static int Run()
    {
        using var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
        using var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };

        var opts = new EnumerationOptions
        {
            IgnoreInaccessible = true,
            RecurseSubdirectories = false,
        };

        string? line;
        while ((line = reader.ReadLine()) is not null)
        {
            var dir = line.Trim();
            if (dir.Length == 0)
            {
                continue;
            }

            EnumResult result;
            try
            {
                if (!Directory.Exists(dir))
                {
                    result = new EnumResult(0, [], null);
                }
                else
                {
                    var (files, dirs) = EnumerateWithRetry(dir, opts);
                    result = new EnumResult(files, dirs, null);
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                result = new EnumResult(0, [], ex.Message);
            }
            catch (Exception ex)
            {
                result = new EnumResult(0, [], ex.Message);
            }

            writer.WriteLine(JsonSerializer.Serialize(result));
        }

        return 0;
    }

    private static (int Files, List<string> Dirs) EnumerateWithRetry(string dir, EnumerationOptions opts)
    {
        for (var attempt = 1; attempt <= 3; attempt++)
        {
            try
            {
                var files = Directory.EnumerateFiles(dir, "*", opts).Count();
                var dirs = Directory.EnumerateDirectories(dir, "*", opts).ToList();
                return (files, dirs);
            }
            catch (IOException) when (attempt < 3)
            {
                Thread.Sleep(400 * attempt);
            }
        }

        var finalFiles = Directory.EnumerateFiles(dir, "*", opts).Count();
        var finalDirs = Directory.EnumerateDirectories(dir, "*", opts).ToList();
        return (finalFiles, finalDirs);
    }
}
