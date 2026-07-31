// DiagModule.cs
// Fruehestmoeglicher Einstiegspunkt fuer .NET Framework (net48):
// Schreibt in %TEMP%\NXPLMInterface_module.log.
// Keine externen Abhaengigkeiten.

// Fuer .NET Framework: ModuleInitializerAttribute nicht eingebaut.
// Wir definieren es selbst – der Compiler erkennt es am voll-qualifizierten Namen.

using System;
using System.IO;
using System.Runtime.CompilerServices;

// ModuleInitializerAttribute is built-in for .NET 5+; define it manually for net48.
namespace System.Runtime.CompilerServices
{
    [AttributeUsage(AttributeTargets.Method, AllowMultiple = false)]
    internal sealed class ModuleInitializerAttribute : Attribute { }
}

namespace NXPLMInterface
{
    internal static class DiagModule
    {
        [ModuleInitializer]
        internal static void OnLoad()
        {
            try
            {
                var log = Path.Combine(Path.GetTempPath(), "NXPLMInterface_module.log");
                var sb  = new System.Text.StringBuilder();
                sb.AppendLine($"[{DateTime.Now:HH:mm:ss.fff}] Assembly geladen (ModuleInitializer).");
                sb.AppendLine($"  Assembly : {typeof(DiagModule).Assembly.Location}");
                sb.AppendLine($"  Runtime  : {System.Runtime.InteropServices.RuntimeEnvironment.GetSystemVersion()}");
                sb.AppendLine($"  UGII_USER_DIR              = {Environment.GetEnvironmentVariable("UGII_USER_DIR") ?? "(nicht gesetzt)"}");
                sb.AppendLine($"  UGII_CUSTOM_DIRECTORY_FILE = {Environment.GetEnvironmentVariable("UGII_CUSTOM_DIRECTORY_FILE") ?? "(nicht gesetzt)"}");
                sb.AppendLine($"  UGII_BASE_DIR              = {Environment.GetEnvironmentVariable("UGII_BASE_DIR") ?? "(nicht gesetzt)"}");
                sb.AppendLine($"  USER_STARTUP               = {Environment.GetEnvironmentVariable("USER_STARTUP") ?? "(nicht gesetzt)"}");
                File.AppendAllText(log, sb.ToString());
            }
            catch { /* Logging darf niemals crashen */ }
        }
    }
}
