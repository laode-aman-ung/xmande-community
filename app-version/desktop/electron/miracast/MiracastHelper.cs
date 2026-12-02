using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Windows.Devices.Enumeration;
using Windows.Foundation;
using Windows.Media.Casting;
using Windows.Media.Core;
using Windows.Media.MediaProperties;
using Windows.Media.Playback;
using Windows.Storage.Streams;

namespace XoneMiracast
{
    internal sealed class DeviceEntry
    {
        public string Id;
        public string Name;
        public string Kind;
    }

    internal static class Program
    {
        private static int Main(string[] args)
        {
            if (args.Length == 0)
            {
                Console.Error.WriteLine("Usage: xone-miracast <discover|stream> ...");
                return 2;
            }

            try
            {
                string mode = args[0].ToLowerInvariant();
                if (mode == "discover")
                {
                    int timeoutMs = 4500;
                    for (int i = 1; i < args.Length - 1; i++)
                    {
                        int parsed;
                        if (args[i] == "--timeout" && int.TryParse(args[i + 1], out parsed))
                            timeoutMs = Math.Max(1000, Math.Min(15000, parsed));
                    }
                    return DiscoverAsync(timeoutMs).GetAwaiter().GetResult();
                }
                if (mode == "stream" && args.Length >= 5)
                {
                    string deviceId = args[1];
                    uint width = uint.Parse(args[2]);
                    uint height = uint.Parse(args[3]);
                    uint fps = Math.Max(1, Math.Min(30, uint.Parse(args[4])));
                    return StreamAsync(deviceId, width, height, fps).GetAwaiter().GetResult();
                }

                Console.Error.WriteLine("Invalid arguments.");
                return 2;
            }
            catch (Exception ex)
            {
                EmitJson("error", ex.Message);
                return 1;
            }
        }

        private static Task<T> AwaitOp<T>(IAsyncOperation<T> op)
        {
            var tcs = new TaskCompletionSource<T>();
            op.Completed = (info, status) =>
            {
                try
                {
                    if (status == AsyncStatus.Completed) tcs.TrySetResult(info.GetResults());
                    else if (status == AsyncStatus.Canceled) tcs.TrySetCanceled();
                    else tcs.TrySetException(info.ErrorCode ?? new Exception("WinRT async error"));
                }
                catch (Exception ex)
                {
                    tcs.TrySetException(ex);
                }
            };
            return tcs.Task;
        }

        private static async Task<int> DiscoverAsync(int timeoutMs)
        {
            var found = new Dictionary<string, DeviceEntry>(StringComparer.OrdinalIgnoreCase);
            var sync = new object();

            string videoSelector =
                "(System.Devices.DevObjectType:=6) AND (" +
                "(System.Devices.AepContainer.ProtocolIds:~~\"{0407D24E-53DE-4C9A-9BA1-9CED54641188}\" AND System.Devices.AepContainer.IsPresent:=System.StructuredQueryType.Boolean#True) OR " +
                "((System.Devices.AepContainer.ProtocolIds:~~\"{0E261DE4-12F0-46E6-91BA-428607CCEF64}\" AND System.Devices.AepContainer.Categories:~~\"Multimedia.DMR\") AND System.Devices.AepContainer.SupportsVideo:=System.StructuredQueryType.Boolean#True)" +
                ")";
            var props = new[] { "System.Devices.AepContainer.ProtocolIds" };
            var watcher = DeviceInformation.CreateWatcher(videoSelector, props);

            watcher.Added += (s, info) =>
            {
                if (string.IsNullOrEmpty(info.Id) || string.IsNullOrWhiteSpace(info.Name)) return;
                string kind = "dlna";
                object rawProto;
                if (info.Properties != null && info.Properties.TryGetValue("System.Devices.AepContainer.ProtocolIds", out rawProto) && rawProto != null)
                {
                    var protos = rawProto as string[];
                    if (protos != null)
                    {
                        foreach (string p in protos)
                        {
                            if (p != null && p.IndexOf("0407D24E-53DE-4C9A-9BA1-9CED54641188", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                kind = "miracast";
                                break;
                            }
                        }
                    }
                }
                lock (sync)
                {
                    found[info.Id] = new DeviceEntry
                    {
                        Id = info.Id,
                        Name = info.Name.Trim(),
                        Kind = kind
                    };
                }
            };

            watcher.Updated += (s, upd) => { };
            var done = new TaskCompletionSource<bool>();
            watcher.EnumerationCompleted += (s, e) => done.TrySetResult(true);

            watcher.Start();
            await Task.WhenAny(done.Task, Task.Delay(timeoutMs));
            try { watcher.Stop(); } catch { }

            var sb = new StringBuilder();
            sb.Append('[');
            bool first = true;
            lock (sync)
            {
                foreach (var kv in found)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    sb.Append("{\"id\":\"").Append(Escape(kv.Value.Id))
                      .Append("\",\"name\":\"").Append(Escape(kv.Value.Name))
                      .Append("\",\"kind\":\"").Append(Escape(kv.Value.Kind))
                      .Append("\"}");
                }
            }
            sb.Append(']');
            Console.WriteLine(sb.ToString());
            return 0;
        }

        private static async Task<int> StreamAsync(string deviceId, uint width, uint height, uint fps)
        {
            int frameBytes = checked((int)(width * height * 4));
            byte[] latestFrame = new byte[frameBytes];
            for (int i = 0; i < frameBytes; i += 4)
            {
                latestFrame[i] = 0x11;
                latestFrame[i + 1] = 0x11;
                latestFrame[i + 2] = 0x11;
                latestFrame[i + 3] = 0xFF;
            }
            object frameLock = new object();
            var stopCts = new CancellationTokenSource();

            var readerTask = Task.Run(() =>
            {
                try
                {
                    using (Stream stdin = Console.OpenStandardInput())
                    {
                        byte[] lenBuf = new byte[4];
                        byte[] scratch = new byte[frameBytes];
                        while (!stopCts.IsCancellationRequested)
                        {
                            if (!ReadExact(stdin, lenBuf, 0, 4)) break;
                            int len = BitConverter.ToInt32(lenBuf, 0);
                            if (len <= 0 || len > frameBytes) break;
                            if (!ReadExact(stdin, scratch, 0, len)) break;
                            if (len == frameBytes)
                            {
                                lock (frameLock)
                                {
                                    System.Buffer.BlockCopy(scratch, 0, latestFrame, 0, frameBytes);
                                }
                            }
                        }
                    }
                }
                catch { }
                finally
                {
                    stopCts.Cancel();
                }
            });

            var videoProps = VideoEncodingProperties.CreateUncompressed(MediaEncodingSubtypes.Bgra8, width, height);
            videoProps.FrameRate.Numerator = fps;
            videoProps.FrameRate.Denominator = 1;
            var descriptor = new VideoStreamDescriptor(videoProps);
            var mss = new MediaStreamSource(descriptor)
            {
                IsLive = true,
                BufferTime = TimeSpan.Zero,
                CanSeek = false
            };

            long frameIndex = 0;
            long ticksPerFrame = TimeSpan.FromSeconds(1.0 / fps).Ticks;
            byte[] sampleCopy = new byte[frameBytes];

            mss.Starting += (s, args) =>
            {
                args.Request.SetActualStartPosition(TimeSpan.Zero);
            };

            mss.SampleRequested += (s, args) =>
            {
                if (stopCts.IsCancellationRequested)
                {
                    args.Request.Sample = null;
                    return;
                }
                lock (frameLock)
                {
                    System.Buffer.BlockCopy(latestFrame, 0, sampleCopy, 0, frameBytes);
                }
                IBuffer ibuf;
                using (var writer = new DataWriter())
                {
                    writer.WriteBytes(sampleCopy);
                    ibuf = writer.DetachBuffer();
                }
                var ts = TimeSpan.FromTicks(frameIndex * ticksPerFrame);
                frameIndex++;
                var sample = MediaStreamSample.CreateFromBuffer(ibuf, ts);
                sample.Duration = TimeSpan.FromTicks(ticksPerFrame);
                sample.KeyFrame = true;
                args.Request.Sample = sample;
            };

            var player = new MediaPlayer
            {
                AutoPlay = true,
                IsMuted = true
            };
            player.Source = MediaSource.CreateFromMediaStreamSource(mss);

            EmitJson("stage", "resolving_device");
            CastingDevice device = await AwaitOp(CastingDevice.FromIdAsync(deviceId));
            if (device == null)
            {
                EmitJson("error", "Miracast / casting device not found.");
                player.Dispose();
                return 1;
            }

            CastingConnection connection = device.CreateCastingConnection();
            var disconnected = new TaskCompletionSource<bool>();
            CastingConnectionState highestState = CastingConnectionState.Disconnected;
            string lastError = null;
            connection.ErrorOccurred += (s, e) =>
            {
                lastError = string.IsNullOrEmpty(e.Message) ? e.ErrorStatus.ToString() : e.Message;
                EmitJson("error", lastError);
                disconnected.TrySetResult(true);
            };
            connection.StateChanged += (s, e) =>
            {
                CastingConnectionState current = connection.State;
                if ((int)current > (int)highestState) highestState = current;
                EmitJson("stage", "cast_state_" + current);
                if (current == CastingConnectionState.Disconnected)
                {
                    disconnected.TrySetResult(true);
                }
            };

            EmitJson("stage", "starting_cast");
            CastingConnectionErrorStatus status = await AwaitOp(connection.RequestStartCastingAsync(player.GetAsCastingSource()));
            if (status != CastingConnectionErrorStatus.Succeeded)
            {
                EmitJson("error", "Failed to start casting: " + status);
                player.Dispose();
                return 1;
            }

            EmitJson("connected", device.FriendlyName ?? "Wireless Display");

            await Task.WhenAny(disconnected.Task, WaitCancelledAsync(stopCts.Token));

            try { await AwaitOp(connection.DisconnectAsync()); } catch { }
            try { connection.Dispose(); } catch { }
            try { player.Dispose(); } catch { }

            // The receiver can drop the link after RequestStartCastingAsync reports success but
            // before it ever starts rendering (e.g. Wi-Fi Direct/RTSP handshake failing). Report
            // whatever concrete reason we have instead of a bare "disconnected".
            string reason = lastError;
            if (string.IsNullOrEmpty(reason) && highestState < CastingConnectionState.Rendering)
            {
                reason = "The Wireless Display dropped the connection before it started rendering (last state: " + highestState + ").";
            }
            EmitJson("stopped", reason ?? "disconnected");
            return 0;
        }

        private static Task WaitCancelledAsync(CancellationToken token)
        {
            var tcs = new TaskCompletionSource<bool>();
            if (token.IsCancellationRequested) tcs.TrySetResult(true);
            else token.Register(() => tcs.TrySetResult(true));
            return tcs.Task;
        }

        private static bool ReadExact(Stream stream, byte[] buffer, int offset, int count)
        {
            int total = 0;
            while (total < count)
            {
                int read = stream.Read(buffer, offset + total, count - total);
                if (read <= 0) return false;
                total += read;
            }
            return true;
        }

        private static void EmitJson(string ev, string message)
        {
            Console.WriteLine("{\"event\":\"" + Escape(ev) + "\",\"message\":\"" + Escape(message ?? "") + "\"}");
            Console.Out.Flush();
        }

        private static string Escape(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            var sb = new StringBuilder(s.Length);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 32) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }
    }
}
