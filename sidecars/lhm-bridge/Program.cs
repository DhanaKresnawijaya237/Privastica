using System.Security.Principal;
using System.Text;
using System.Text.Json;
using DiskInfoToolkit.Enums.Interop;
using LibreHardwareMonitor.Hardware;
using LibreHardwareMonitor.Hardware.Storage;

internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private static async Task<int> Main(string[] args)
    {
        var interval = 1000;
        if (args.Length != 0 &&
            (args.Length != 2 || args[0] != "--interval" || !int.TryParse(args[1], out interval) || interval < 1))
        {
            Console.Error.WriteLine("Usage: lhm-bridge [--interval <positive milliseconds>]");
            return 2;
        }

        using var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        Console.SetOut(Console.Error);
        using var timer = new PeriodicTimer(Timeout.InfiniteTimeSpan);
        using var shutdown = new CancellationTokenSource();
        var intervalLock = new object();
        var sampling = false;
        void SetInterval(int milliseconds)
        {
            lock (intervalLock)
            {
                interval = milliseconds;
                if (sampling)
                {
                    timer.Period = TimeSpan.FromMilliseconds(interval);
                }
            }
        }

        // A dedicated reader notices a closed pipe even while a hardware call is in progress.
        _ = Task.Factory.StartNew(() => ReadCommands(SetInterval, shutdown), CancellationToken.None,
            TaskCreationOptions.LongRunning, TaskScheduler.Default);

        using var identity = WindowsIdentity.GetCurrent();
        var isAdmin = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        var pawnIoInstalled = LibreHardwareMonitor.PawnIo.PawnIo.IsInstalled;
        var computer = new Computer
        {
            IsCpuEnabled = true,
            IsGpuEnabled = true,
            IsMemoryEnabled = true,
            IsMotherboardEnabled = true,
            IsControllerEnabled = true,
            IsStorageEnabled = true,
        };

        try
        {
            computer.Open();
            lock (intervalLock)
            {
                sampling = true;
                timer.Period = TimeSpan.FromMilliseconds(interval);
            }
            while (await timer.WaitForNextTickAsync(shutdown.Token))
            {
                var visitor = new UpdateVisitor();
                computer.Accept(visitor);
                var frame = new
                {
                    timestampMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    sensors = visitor.Sensors,
                    smartDrives = visitor.SmartDrives,
                    status = new { ok = true, isAdmin, pawnIoInstalled, sensorCount = visitor.Sensors.Count },
                };
                output.WriteLine(JsonSerializer.Serialize(frame, JsonOptions));
            }
        }
        catch (OperationCanceledException) when (shutdown.IsCancellationRequested)
        {
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error);
            return 1;
        }
        finally
        {
            computer.Close();
        }

        return 0;
    }

    private static void ReadCommands(Action<int> setInterval, CancellationTokenSource shutdown)
    {
        try
        {
            while (Console.In.ReadLine() is { } line)
            {
                try
                {
                    using var command = JsonDocument.Parse(line);
                    var root = command.RootElement;
                    if (root.ValueKind != JsonValueKind.Object ||
                        !root.TryGetProperty("cmd", out var name) || name.ValueKind != JsonValueKind.String)
                    {
                        continue;
                    }

                    if (name.ValueEquals("shutdown"))
                    {
                        shutdown.Cancel();
                        return;
                    }

                    if (name.ValueEquals("interval") && root.TryGetProperty("ms", out var ms) &&
                        ms.ValueKind == JsonValueKind.Number && ms.TryGetInt32(out var interval) && interval > 0)
                    {
                        setInterval(interval);
                    }
                }
                catch (JsonException)
                {
                    Console.Error.WriteLine("Ignored malformed sidecar command.");
                }
            }
        }
        catch (IOException)
        {
            // A broken input pipe is equivalent to EOF.
        }

        Environment.Exit(0);
    }
}

internal sealed record SensorReading(string Id, string HardwareId, string HardwareGroup, string HardwareName,
    string SensorType, string Name, float Value, float Min, float Max, string Unit);

internal sealed record SmartDrive(string Name, string? DeviceId, int? TemperatureC, int? HealthPct, string Status);

internal sealed class UpdateVisitor : IVisitor
{
    public List<SensorReading> Sensors { get; } = [];
    public List<SmartDrive> SmartDrives { get; } = [];

    public void VisitComputer(IComputer computer) => computer.Traverse(this);

    public void VisitHardware(IHardware hardware)
    {
        hardware.Update();
        var hardwareId = hardware.Identifier.ToString();
        var group = hardware.HardwareType switch
        {
            HardwareType.Cpu => "CPU",
            HardwareType.GpuAmd or HardwareType.GpuIntel or HardwareType.GpuNvidia => "GPU",
            HardwareType.SuperIO or HardwareType.EmbeddedController => "Motherboard",
            _ => hardware.HardwareType.ToString(),
        };

        foreach (var sensor in hardware.Sensors)
        {
            if (Finite(sensor.Value) is { } value)
            {
                Sensors.Add(new SensorReading(sensor.Identifier.ToString(), hardwareId, group, hardware.Name,
                    sensor.SensorType.ToString(), sensor.Name, value, Finite(sensor.Min) ?? value,
                    Finite(sensor.Max) ?? value, Unit(sensor.SensorType)));
            }
        }

        if (hardware is StorageDevice drive)
        {
            var storage = drive.Storage;
            var smart = storage.Smart;
            var status = smart.DiskStatus switch
            {
                DiskStatus.Good => "Healthy",
                DiskStatus.Caution => "Warning",
                DiskStatus.Bad => "Critical",
                _ => "Unknown",
            };
            SmartDrives.Add(new SmartDrive(drive.Name,
                storage.DriveNumber >= 0 ? $"PhysicalDrive{storage.DriveNumber}" : null,
                smart.Temperature, smart.Life is >= 0 and <= 100 ? smart.Life : null, status));
        }

        foreach (var child in hardware.SubHardware)
        {
            child.Accept(this);
        }
    }

    public void VisitSensor(ISensor sensor) { }
    public void VisitParameter(IParameter parameter) { }

    private static float? Finite(float? number) => number is { } value && float.IsFinite(value) ? value : null;

    private static string Unit(SensorType type) => type switch
    {
        SensorType.Voltage => "V",
        SensorType.Current => "A",
        SensorType.Power => "W",
        SensorType.Clock => "MHz",
        SensorType.Temperature => "°C",
        SensorType.Load or SensorType.Control or SensorType.Level or SensorType.Humidity => "%",
        SensorType.Frequency => "Hz",
        SensorType.Fan => "RPM",
        SensorType.Flow => "L/h",
        SensorType.Data => "GiB",
        SensorType.SmallData => "MiB",
        SensorType.Throughput => "B/s",
        SensorType.TimeSpan => "s",
        SensorType.Timing => "ns",
        SensorType.Energy => "mWh",
        SensorType.Noise => "dBA",
        SensorType.Conductivity => "µS/cm",
        _ => "",
    };
}
