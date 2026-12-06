using System.Buffers;
using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Security.Principal;
using System.Text.Json;
using System.Threading.Channels;
using DiskInfoToolkit.Enums.Interop;
using LibreHardwareMonitor.Hardware;
using LibreHardwareMonitor.Hardware.Storage;

internal static class Program
{
    private enum Mode { Active, Tray }

    private readonly record struct SamplingCommand(int? Interval = null, bool? Paused = null, Mode? Mode = null);

    private static async Task<int> Main(string[] args)
    {
        var interval = 1000;
        if (args.Length != 0 &&
            (args.Length != 2 || args[0] != "--interval" || !int.TryParse(args[1], out interval) || interval < 1))
        {
            Console.Error.WriteLine("Usage: lhm-bridge [--interval <positive milliseconds>]");
            return 2;
        }

        using var output = Console.OpenStandardOutput();
        Console.SetOut(Console.Error);
        using var shutdown = new CancellationTokenSource();
        var commands = Channel.CreateUnbounded<SamplingCommand>(new() { SingleReader = true, SingleWriter = true });

        // A dedicated reader notices a closed pipe even while a hardware call is in progress.
        _ = Task.Factory.StartNew(() => ReadCommands(commands.Writer, shutdown), CancellationToken.None,
            TaskCreationOptions.LongRunning, TaskScheduler.Default);

        using var identity = WindowsIdentity.GetCurrent();
        var isAdmin = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        var pawnIoInstalled = LibreHardwareMonitor.PawnIo.PawnIo.IsInstalled;
        var computer = new Computer { IsCpuEnabled = true, IsGpuEnabled = true };

        try
        {
            computer.Open();
            var visitor = new UpdateVisitor();
            var buffer = new ArrayBufferWriter<byte>(32 * 1024);
            using var json = new Utf8JsonWriter(buffer);
            var mode = Mode.Active;
            var paused = false;
            var fullHardwareOpen = false;

            long? lastSample = null;
            var commandPending = commands.Reader.WaitToReadAsync(shutdown.Token).AsTask();
            while (!shutdown.IsCancellationRequested)
            {
                var previousMode = mode;
                var wasPaused = paused;
                while (commands.Reader.TryRead(out var command))
                {
                    interval = command.Interval ?? interval;
                    paused = command.Paused ?? paused;
                    mode = command.Mode ?? mode;
                }
                if (commandPending.IsCompleted)
                {
                    commandPending = commands.Reader.WaitToReadAsync(shutdown.Token).AsTask();
                }
                if (paused)
                {
                    await commandPending;
                    continue;
                }

                var tray = mode == Mode.Tray;
                var period = TimeSpan.FromMilliseconds(tray ? 3000 : interval);
                // Publish immediately on startup, when an active consumer appears, or when polling resumes.
                if (lastSample is { } previousSample && !wasPaused && (tray || previousMode == mode))
                {
                    var remaining = period - Stopwatch.GetElapsedTime(previousSample);
                    if (remaining > TimeSpan.Zero)
                    {
                        using var delay = new CancellationTokenSource();
                        if (await Task.WhenAny(commandPending, Task.Delay(remaining, delay.Token)) == commandPending)
                        {
                            delay.Cancel();
                            continue;
                        }
                    }
                }
                shutdown.Token.ThrowIfCancellationRequested();
                lastSample = Stopwatch.GetTimestamp();

                if (!tray && !fullHardwareOpen)
                {
                    EnableSubsystem("Memory", () => computer.IsMemoryEnabled = true);
                    EnableSubsystem("Motherboard", () => computer.IsMotherboardEnabled = true);
                    EnableSubsystem("Controller", () => computer.IsControllerEnabled = true);
                    EnableSubsystem("Storage", () => computer.IsStorageEnabled = true);
                    fullHardwareOpen = true;
                }
                visitor.Sample(computer, tray);
                WriteFrame(json, visitor, tray, isAdmin, pawnIoInstalled);
                json.Flush();
                output.Write(buffer.WrittenSpan);
                output.WriteByte((byte)'\n');
                output.Flush();
                buffer.ResetWrittenCount();
                json.Reset(buffer);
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

    private static void EnableSubsystem(string name, Action enable)
    {
        try
        {
            enable();
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"Failed to enable {name} hardware monitoring: {error.Message}");
        }
    }

    private static void WriteFrame(Utf8JsonWriter json, UpdateVisitor visitor, bool tray, bool isAdmin, bool pawnIoInstalled)
    {
        json.WriteStartObject();
        json.WriteNumber("timestampMs"u8, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        json.WriteStartArray("sensors"u8);
        foreach (var sensor in visitor.Sensors)
        {
            sensor.Write(json);
        }
        if (!tray)
        {
            foreach (var sensor in visitor.StorageSensors)
            {
                sensor.Write(json);
            }
        }
        json.WriteEndArray();

        json.WriteStartArray("smartDrives"u8);
        foreach (var drive in visitor.SmartDrives)
        {
            drive.Write(json);
        }
        json.WriteEndArray();

        json.WriteStartObject("status"u8);
        json.WriteBoolean("ok"u8, true);
        json.WriteBoolean("isAdmin"u8, isAdmin);
        json.WriteBoolean("pawnIoInstalled"u8, pawnIoInstalled);
        json.WriteNumber("sensorCount"u8, visitor.Sensors.Count + (tray ? 0 : visitor.StorageSensors.Count));
        json.WriteEndObject();
        json.WriteEndObject();
    }

    private static void ReadCommands(ChannelWriter<SamplingCommand> commands, CancellationTokenSource shutdown)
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

                    if (name.ValueEquals("shutdown"u8))
                    {
                        shutdown.Cancel();
                        return;
                    }
                    if (name.ValueEquals("interval"u8) && root.TryGetProperty("ms", out var ms) &&
                        ms.ValueKind == JsonValueKind.Number && ms.TryGetInt32(out var interval) && interval > 0)
                    {
                        commands.TryWrite(new(Interval: interval));
                    }
                    if (name.ValueEquals("pause"u8) && root.TryGetProperty("paused", out var paused) &&
                        paused.ValueKind is JsonValueKind.True or JsonValueKind.False)
                    {
                        commands.TryWrite(new(Paused: paused.GetBoolean()));
                    }
                    if (name.ValueEquals("mode"u8) && root.TryGetProperty("mode", out var mode) &&
                        mode.ValueKind == JsonValueKind.String)
                    {
                        if (mode.ValueEquals("tray"u8))
                            commands.TryWrite(new(Mode: Mode.Tray));
                        else if (mode.ValueEquals("active"u8))
                            commands.TryWrite(new(Mode: Mode.Active));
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

internal sealed record SensorMetadata(JsonEncodedText Id, JsonEncodedText HardwareId, JsonEncodedText HardwareGroup,
    JsonEncodedText HardwareName, JsonEncodedText SensorType, JsonEncodedText Name, JsonEncodedText Unit);

internal readonly record struct SensorReading(SensorMetadata Metadata, float Value, float Min, float Max)
{
    public void Write(Utf8JsonWriter json)
    {
        json.WriteStartObject();
        json.WriteString(JsonFields.Id, Metadata.Id);
        json.WriteString(JsonFields.HardwareId, Metadata.HardwareId);
        json.WriteString(JsonFields.HardwareGroup, Metadata.HardwareGroup);
        json.WriteString(JsonFields.HardwareName, Metadata.HardwareName);
        json.WriteString(JsonFields.SensorType, Metadata.SensorType);
        json.WriteString(JsonFields.Name, Metadata.Name);
        json.WriteNumber("value"u8, Value);
        json.WriteNumber("min"u8, Min);
        json.WriteNumber("max"u8, Max);
        json.WriteString(JsonFields.Unit, Metadata.Unit);
        json.WriteEndObject();
    }

    private static class JsonFields
    {
        public static readonly JsonEncodedText Id = JsonEncodedText.Encode("id");
        public static readonly JsonEncodedText HardwareId = JsonEncodedText.Encode("hardwareId");
        public static readonly JsonEncodedText HardwareGroup = JsonEncodedText.Encode("hardwareGroup");
        public static readonly JsonEncodedText HardwareName = JsonEncodedText.Encode("hardwareName");
        public static readonly JsonEncodedText SensorType = JsonEncodedText.Encode("sensorType");
        public static readonly JsonEncodedText Name = JsonEncodedText.Encode("name");
        public static readonly JsonEncodedText Unit = JsonEncodedText.Encode("unit");
    }
}

internal readonly record struct SmartDrive(string Name, string? DeviceId, int? TemperatureC, int? HealthPct, string Status)
{
    public void Write(Utf8JsonWriter json)
    {
        json.WriteStartObject();
        json.WriteString("name"u8, Name);
        json.WriteString("deviceId"u8, DeviceId);
        if (TemperatureC is { } temperature) json.WriteNumber("temperatureC"u8, temperature);
        else json.WriteNull("temperatureC"u8);
        if (HealthPct is { } health) json.WriteNumber("healthPct"u8, health);
        else json.WriteNull("healthPct"u8);
        json.WriteString("status"u8, Status);
        json.WriteEndObject();
    }
}

internal sealed class UpdateVisitor : IVisitor
{
    private sealed record HardwareMetadata(JsonEncodedText Id, JsonEncodedText Group, JsonEncodedText Name);

    private readonly ConditionalWeakTable<IHardware, HardwareMetadata> hardwareMetadata = new();
    private readonly ConditionalWeakTable<ISensor, SensorMetadata> sensorMetadata = new();
    private bool tray;
    private bool refreshStorage;
    private long? lastStorageSample;

    public List<SensorReading> Sensors { get; } = [];
    public List<SensorReading> StorageSensors { get; } = [];
    public List<SmartDrive> SmartDrives { get; } = [];

    public void Sample(IComputer computer, bool trayMode)
    {
        tray = trayMode;
        refreshStorage = !tray && (lastStorageSample is not { } last ||
            Stopwatch.GetElapsedTime(last) >= TimeSpan.FromSeconds(30));
        Sensors.Clear();
        if (refreshStorage)
        {
            lastStorageSample = Stopwatch.GetTimestamp();
            StorageSensors.Clear();
            SmartDrives.Clear();
        }
        computer.Accept(this);
    }

    public void VisitComputer(IComputer computer) => computer.Traverse(this);

    public void VisitHardware(IHardware hardware)
    {
        var type = hardware.HardwareType;
        var storage = type == HardwareType.Storage;
        if ((tray && type is not (HardwareType.Cpu or HardwareType.GpuAmd or HardwareType.GpuIntel or HardwareType.GpuNvidia)) ||
            (storage && !refreshStorage))
        {
            return;
        }

        try
        {
            hardware.Update();
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"Failed to update {hardware.HardwareType} ({hardware.Name}): {error.Message}");
            return;
        }
        var readings = storage ? StorageSensors : Sensors;
        foreach (var sensor in hardware.Sensors)
        {
            if (Finite(sensor.Value) is not { } value)
            {
                continue;
            }
            if (!sensorMetadata.TryGetValue(sensor, out var metadata))
            {
                if (!hardwareMetadata.TryGetValue(hardware, out var device))
                {
                    var group = type switch
                    {
                        HardwareType.Cpu => "CPU",
                        HardwareType.GpuAmd or HardwareType.GpuIntel or HardwareType.GpuNvidia => "GPU",
                        HardwareType.SuperIO or HardwareType.EmbeddedController => "Motherboard",
                        _ => type.ToString(),
                    };
                    device = new(JsonEncodedText.Encode(hardware.Identifier.ToString()), JsonEncodedText.Encode(group),
                        JsonEncodedText.Encode(hardware.Name));
                    hardwareMetadata.Add(hardware, device);
                }
                metadata = new(JsonEncodedText.Encode(sensor.Identifier.ToString()), device.Id, device.Group, device.Name,
                    JsonEncodedText.Encode(sensor.SensorType.ToString()), JsonEncodedText.Encode(sensor.Name),
                    JsonEncodedText.Encode(Unit(sensor.SensorType)));
                sensorMetadata.Add(sensor, metadata);
            }
            readings.Add(new(metadata, value, Finite(sensor.Min) ?? value, Finite(sensor.Max) ?? value));
        }

        if (hardware is StorageDevice drive)
        {
            try
            {
                var disk = drive.Storage;
                var smart = disk.Smart;
                var status = smart.DiskStatus switch
                {
                    DiskStatus.Good => "Healthy",
                    DiskStatus.Caution => "Warning",
                    DiskStatus.Bad => "Critical",
                    _ => "Unknown",
                };
                SmartDrives.Add(new(drive.Name, disk.DriveNumber >= 0 ? $"PhysicalDrive{disk.DriveNumber}" : null,
                    smart.Temperature, smart.Life is >= 0 and <= 100 ? smart.Life : null, status));
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"Failed to read SMART data for {drive.Name}: {error.Message}");
            }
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
