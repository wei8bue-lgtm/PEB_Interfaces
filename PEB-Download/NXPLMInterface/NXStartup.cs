using System;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using NXOpen;

namespace NXPLMInterface
{
    // ---------------------------------------------------------------------------
    // NXStartup
    // ---------------------------------------------------------------------------
    // Standard NX Open Add-In entry point.
    //
    // Deployment:
    //   1. Build the project in Release|x64.
    //   2. Copy NXPLMInterface.dll (+ WebView2Loader.dll + wwwroot\) into
    //      an NX startup folder that is listed in your
    //      %UGII_CUSTOM_DIRECTORY_FILE% (udlist.dat / menus/*.men).
    //   3. NX will call Startup() once when the Add-In is loaded.
    //
    // The class name and method signatures are fixed by NX Open – do not rename.
    // ---------------------------------------------------------------------------

    public static class NXStartup
    {
        // -----------------------------------------------------------------------
        // Private fields
        // -----------------------------------------------------------------------

        private static NXBrowserForm? _browserForm;

        // Log file next to the add-in DLL
        private static readonly string LogFile =
            Path.Combine(
                Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)!,
                "NXPLMInterface.log");

        // Temp log written WITHOUT any NX Open dependency.
        // Confirms the DLL was loaded by the CLR at all.
        // Check: %TEMP%\NXPLMInterface_init.log
        static NXStartup()
        {
            try
            {
                var initLog = Path.Combine(Path.GetTempPath(), "NXPLMInterface_init.log");
                File.AppendAllText(initLog,
                    $"[{DateTime.Now:HH:mm:ss.fff}] NXStartup static ctor – DLL geladen." +
                    $" Assembly: {Assembly.GetExecutingAssembly().Location}{Environment.NewLine}");
            }
            catch { }
        }

        private static void Log(string message)
        {
            try
            {
                File.AppendAllText(LogFile,
                    $"[{DateTime.Now:HH:mm:ss.fff}] {message}{Environment.NewLine}");
            }
            catch { /* logging must never crash the add-in */ }
        }

        // -----------------------------------------------------------------------
        // NX Open entry points
        // -----------------------------------------------------------------------

        /// <summary>
        /// Called by NX when the Add-In is loaded (startup or on-demand).
        /// Signature MUST be: public static int Startup() – no parameters, returns int.
        /// </summary>
        public static int Startup()
        {
            Log("Startup() called.");
            try
            {
                Log("Obtaining NX session...");
                Session nxSession = Session.GetSession();
                Log($"NX session obtained. ApplicationName={nxSession.ApplicationName}");

                ShowBrowserForm(nxSession);

                Log("Startup() completed successfully.");
            }
            catch (Exception ex)
            {
                Log($"ERROR in Startup(): {ex}");
                MessageBox.Show(
                    $"PLM Interface konnte nicht gestartet werden:\n\n{ex.Message}",
                    "NX Add-In Fehler",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
            return 0;
        }

        /// <summary>
        /// Called by NX when the Add-In is unloaded.
        /// Return value controls when NX unloads the DLL.
        ///
        ///   "AtTermination"  – keep DLL loaded until NX closes (typical for UI add-ins)
        ///   "Immediately"    – unload right after Startup() returns
        ///   "Explicitly"     – only unload when the user invokes File > Unload Shared Image
        /// </summary>
        public static int GetUnloadOption(string arg)
        {
            // Keep the add-in (and its WinForms window) alive for the entire NX session.
            // NX Open LibraryUnloadOption values: Immediately = 0, Explicitly = 1, AtTermination = 2
            // Change to Session.LibraryUnloadOption.Immediately for one-shot utilities.
            return (int)Session.LibraryUnloadOption.AtTermination;
        }

        // -----------------------------------------------------------------------
        // Private helpers
        // -----------------------------------------------------------------------

        /// <summary>
        /// Creates and shows the <see cref="NXBrowserForm"/> on the UI thread.
        /// WinForms requires all UI work to happen on an STA thread.
        /// NX itself is STA, so no extra marshalling is needed here.
        /// </summary>
        private static void ShowBrowserForm(Session nxSession)
        {
            Log("ShowBrowserForm() called.");

            // Install WinForms SynchronizationContext early so that any
            // async/await code in child controls posts continuations back to
            // this thread (NX main UI thread) instead of a ThreadPool thread.
            if (SynchronizationContext.Current == null)
            {
                SynchronizationContext.SetSynchronizationContext(
                    new WindowsFormsSynchronizationContext());
                Log("WindowsFormsSynchronizationContext installed.");
            }

            // EnableVisualStyles must be called before any handle is created.
            Application.EnableVisualStyles();

            if (_browserForm != null && !_browserForm.IsDisposed)
            {
                _browserForm.BringToFront();
                Log("Form already open – brought to front.");
                return;
            }

            _browserForm = new NXBrowserForm(nxSession);

            _browserForm.FormClosed += (s, e) =>
            {
                Log("PLM Interface window closed.");
                _browserForm = null;
            };

            _browserForm.Show();
            var wwwRoot = Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)!, "wwwroot");
            Log("PLM Interface window shown. WwwRoot: " + wwwRoot);
        }
    }

    // ---------------------------------------------------------------------------
    // StandaloneEntry  (for debugging outside of NX)
    // ---------------------------------------------------------------------------
    // Allows running the project directly (OutputType = WinExe) by setting the
    // <OutputType> in the .csproj to WinExe and calling StandaloneEntry.Run().
    // Comment out or remove this class before deploying as an NX Add-In.
    // ---------------------------------------------------------------------------

    internal static class StandaloneEntry
    {
        [STAThread]
        internal static void Run()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            Console.WriteLine("[Standalone] Starting PLM Interface in standalone mode (no NX session).");

            // Pass null as session – PLMBridge will use dummy/demo data
            using var form = new NXBrowserForm(nxSession: null);
            Application.Run(form);
        }
    }
}
