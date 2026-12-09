using System.ComponentModel;
using System.Diagnostics;
using OpenCfDrive.Core.CloudFiles;
using OpenCfDrive.Core.Configuration;
using OpenCfDrive.Core.Control;
using OpenCfDrive.Service;

if (args.Contains("--preindex-enum", StringComparer.OrdinalIgnoreCase))
{
    return PreindexEnumerator.Run();
}

ConsoleOutput.Connect();

var syncRoot = DriveSettingsFile.Current().SyncRoot.Value;

var unregister = args.Contains("--unregister", StringComparer.OrdinalIgnoreCase);
var unregisterAll = args.Contains("--unregister-all", StringComparer.OrdinalIgnoreCase);

// --stop: ends the other running copies of this same exe (the installer runs
// it before replacing or removing the files). Copies elsewhere are left alone.
if (args.Contains("--stop", StringComparer.OrdinalIgnoreCase))
{
    var stopped = StopOtherInstances();
    Console.WriteLine($"Stopped {stopped} running instance(s).");
    if (!unregister && !unregisterAll)
    {
        return 0;
    }
}

if (unregisterAll)
{
    var registrar = new SyncRootRegistrar();
    var results = registrar.UnregisterAll(syncRoot);
    foreach (var result in results)
    {
        Console.WriteLine(result.Message);
    }

    return results.All(r => r.Success) ? 0 : 1;
}

if (unregister)
{
    var registrar = new SyncRootRegistrar();
    var result = registrar.Unregister(syncRoot);
    Console.WriteLine(result.Message);
    return result.Success ? 0 : 1;
}

// One provider per drive: a second start (the Start Menu shortcut clicked
// twice) would connect to the same sync root and upload everything twice.
// Owned, not just created: the app opens the mutex for a moment to see whether
// the drive's service runs, so its existence alone proves nothing. The wait
// covers such a moment.
using var instance = new Mutex(initiallyOwned: false, ServiceControl.InstanceMutexName(syncRoot));
bool firstInstance;
try
{
    firstInstance = instance.WaitOne(TimeSpan.FromSeconds(2));
}
catch (AbandonedMutexException)
{
    firstInstance = true; // the previous copy ended without releasing it
}

if (!firstInstance)
{
    Console.WriteLine($"OpenCfDrive is already running for '{syncRoot}'.");
    return 0;
}

var builder = Host.CreateApplicationBuilder(args);
var activity = new ActivityLog();
builder.Logging.AddProvider(activity);
builder.Services.AddSingleton(activity);
builder.Services.AddHostedService<SyncWorker>();

var host = builder.Build();
var watchStdin = args.Contains("--watch-stdin", StringComparer.OrdinalIgnoreCase) ||
    string.Equals(Environment.GetEnvironmentVariable(DriveSettingsFile.WatchStdinVariable), "1", StringComparison.OrdinalIgnoreCase);
if (watchStdin)
{
    var lifetime = host.Services.GetRequiredService<IHostApplicationLifetime>();
    _ = Task.Run(async () =>
    {
        try
        {
            var buf = new char[1];
            while (await Console.In.ReadAsync(buf, 0, 1).ConfigureAwait(false) > 0)
            {
            }
        }
        catch
        {
        }
        lifetime.StopApplication();
    });
}
host.Run();
return 0;

static int StopOtherInstances()
{
    var self = Environment.ProcessPath;
    var stopped = 0;
    foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(self)))
    {
        using (process)
        {
            try
            {
                if (process.Id == Environment.ProcessId ||
                    !string.Equals(process.MainModule?.FileName, self, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                process.Kill();
                process.WaitForExit(10_000);
                stopped++;
            }
            catch (Exception ex) when (ex is Win32Exception or InvalidOperationException)
            {
                // Another user's copy, or already gone.
            }
        }
    }

    return stopped;
}
