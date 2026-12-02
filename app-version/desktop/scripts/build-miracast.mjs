import { execFileSync } from "node:child_process";

if (process.platform !== "win32") {
  process.exit(0);
}

const cmd =
  "& 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe' " +
  "/nologo /optimize+ /target:exe /out:'dist-electron\\xone-miracast.exe' " +
  "/r:'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.dll' " +
  "/r:'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.WindowsRuntime.dll' " +
  "/r:'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.InteropServices.WindowsRuntime.dll' " +
  "/r:'C:\\Windows\\System32\\WinMetadata\\Windows.Devices.winmd' " +
  "/r:'C:\\Windows\\System32\\WinMetadata\\Windows.Foundation.winmd' " +
  "/r:'C:\\Windows\\System32\\WinMetadata\\Windows.Media.winmd' " +
  "/r:'C:\\Windows\\System32\\WinMetadata\\Windows.Storage.winmd' " +
  "'electron\\miracast\\MiracastHelper.cs'";

execFileSync(
  "powershell",
  ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd],
  { stdio: "inherit" },
);
