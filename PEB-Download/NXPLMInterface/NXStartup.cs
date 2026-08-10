using System;
using System.IO;
using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Security;
using System.Threading;
using System.Windows.Forms;
using NXOpen;
using NXOpen.MenuBar;

namespace NXPLMInterface
{
    public static class NXStartup
    {
        private static NXBrowserForm? _browserForm;
        private static Session?       _nxSession;

        private static readonly string LogFile =
            Path.Combine(
                Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)!,
                "NXPLMInterface.log");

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
            catch { }
        }

        // -----------------------------------------------------------------------
        // NX Open entry points
        // -----------------------------------------------------------------------

        public static int Startup()
        {
            Log("Startup() called.");
            try
            {
                _nxSession = Session.GetSession();
                Log($"NX session obtained. ApplicationName={_nxSession.ApplicationName}");

                RegisterMenuAction();
                ShowBrowserForm(_nxSession);
                ScheduleAddonEnable();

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

        public static int GetUnloadOption(string arg) =>
            (int)Session.LibraryUnloadOption.AtTermination;

        // -----------------------------------------------------------------------
        // Ribbon + menu registration
        // -----------------------------------------------------------------------

        private static bool _menuRegistered = false;

        private const string AddOnName    = "PEB_PLM_INTERFACE";
        private const string ActionName   = "PEB_PLM_INTERFACE__OPEN_BROWSER";

        private static void RegisterMenuAction()
        {
            if (_menuRegistered) return;
            _menuRegistered = true;
            try
            {
                var menuMgr     = NXOpen.UI.GetUI().MenuBarManager;
                var assemblyDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)!;

                // Try RTB file first (ribbon tab), fall back to GRB (ribbon group).
                var rtbFile    = Path.Combine(assemblyDir, "plm_interface.rtb");
                var grbFile    = Path.Combine(assemblyDir, "plm_interface.grb");
                var ribbonFile = File.Exists(rtbFile) ? rtbFile : grbFile;
                Log($"Ribbon file: {ribbonFile} (exists={File.Exists(ribbonFile)})");

                if (!File.Exists(ribbonFile)) { Log("WARNING: no ribbon file found"); return; }

                var props = menuMgr.NewAddOnProperties();
                props.SaveToggleState(true);
                props.SetTabActiveOnToggle(true);

                menuMgr.RegisterAddOn(
                    AddOnName,
                    new[] { "UG_APP_NOPART", "UG_APP_GATEWAY" },
                    appName => { Log($"[AddOn] initialize: '{appName}'"); },
                    appName => { Log($"[AddOn] enter: '{appName}'"); },
                    appName => { Log($"[AddOn] exit: '{appName}'"); },
                    toggle  => { Log($"[AddOn] toggle: {toggle}"); },
                    props);
                menuMgr.RegisterAddOnRibbonFile(AddOnName, ribbonFile);

                // AddMenuAction must be called directly from Startup() (same pattern as
                // the NX MenuBarCSharpApp sample: RegisterApplication then AddMenuAction
                // immediately, NOT deferred to initializeCallback). The action name uses
                // the AppName__actionName convention so NX scopes it correctly.
                menuMgr.AddMenuAction(ActionName,
                    new MenuBarManager.ActionCallback(buttonEvent =>
                    {
                        Log($"AddMenuAction: {ActionName} invoked.");
                        try { ShowBrowserForm(_nxSession!); }
                        catch (Exception ex) { Log($"AddMenuAction cb: {ex.Message}"); }
                        return MenuBarManager.CallbackStatus.Continue;
                    }));
                Log($"AddMenuAction '{ActionName}' registered.");

                // Native UFMb as belt-and-suspenders (same action name).
                TryRegisterUFMbNative();

                Log("RegisterAddOn + RegisterAddOnRibbonFile done.");

                menuMgr.RegisterApplicationSwitchCallback((appId, reason) =>
                    Log($"App switch: '{appId}', {reason}"));
            }
            catch (Exception ex)
            {
                Log($"RegisterMenuAction error: {ex.Message}");
            }
        }

        // -----------------------------------------------------------------------
        // Deferred add-on enable — fires after NX finishes initializing.
        // On the first run this enables our add-on and saves the state;
        // on subsequent runs NX loads the saved "on" state automatically.
        // -----------------------------------------------------------------------

        // -----------------------------------------------------------------------
        // Direct native P/Invoke to UF_MB_add_actions in libugopenint.dll.
        // The NXOpen.UF managed wrapper (UFMb.AddActions) crashes with an
        // AccessViolationException because its struct layout is wrong for x64.
        // The native layout is exactly 3 IntPtrs (24 bytes): name ptr, cb ptr, data ptr.
        // The array must be null-terminated (last entry = all zeros).
        // -----------------------------------------------------------------------

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeUFMbAction
        {
            public IntPtr name; // char* ANSI action name
            public IntPtr cb;   // callback function pointer
            public IntPtr data; // client data (void*)
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int NativeUFMbCbDelegate(IntPtr w, IntPtr clientData, IntPtr button);

        [DllImport("libugopenint.dll", CallingConvention = CallingConvention.Cdecl,
                   EntryPoint = "UF_MB_add_actions")]
        private static extern void UF_MB_add_actions(
            [In, MarshalAs(UnmanagedType.LPArray)] NativeUFMbAction[] actions);

        private static NativeUFMbCbDelegate? _nativeUFMbCb;
        private static IntPtr _nativeUFMbNamePtr = IntPtr.Zero;

        private static bool _addonEnabled = false;

        private static void ScheduleAddonEnable()
        {
            var timer = new System.Windows.Forms.Timer { Interval = 3000 };
            timer.Tick += (_, __) =>
            {
                timer.Stop();
                timer.Dispose();
                if (_addonEnabled) return;
                _addonEnabled = true;

                // 1. Enable add-on toggle.
                try
                {
                    var menuMgr = NXOpen.UI.GetUI().MenuBarManager;
                    bool current = menuMgr.GetAddOnToggleButton("PEB_PLM_INTERFACE");
                    Log($"GetAddOnToggleButton = {current}");
                    if (!current)
                    {
                        menuMgr.SetAddOnToggleButton("PEB_PLM_INTERFACE", true);
                        Log("SetAddOnToggleButton(true) done — add-on enabled.");
                    }
                    else
                    {
                        Log("Add-on already enabled (saved state).");
                    }
                }
                catch (Exception ex)
                {
                    Log($"SetAddOnToggleButton: {ex.Message}");
                }

                // UFMb action already registered in RegisterMenuAction() at startup.
            };
            timer.Start();
            Log("Add-on enable scheduled in 3 s.");
        }

        [HandleProcessCorruptedStateExceptions]
        [SecurityCritical]
        private static void TryRegisterUFMbNative()
        {
            if (_nativeUFMbCb != null) { Log("UFMb already registered."); return; }
            try
            {
                // Keep the delegate and name pointer alive for the entire NX session.
                _nativeUFMbCb = new NativeUFMbCbDelegate((w, data, btn) =>
                {
                    Log("Native UFMb: PLM_OPEN_BROWSER clicked.");
                    try { ShowBrowserForm(_nxSession!); }
                    catch (Exception ex) { Log($"Native UFMb cb: {ex.Message}"); }
                    return 0; // CbContinue
                });

                _nativeUFMbNamePtr = Marshal.StringToHGlobalAnsi(ActionName);
                var cbPtr          = Marshal.GetFunctionPointerForDelegate(_nativeUFMbCb);

                // Null-terminated action table (last entry all zeros).
                var actions = new NativeUFMbAction[]
                {
                    new NativeUFMbAction { name = _nativeUFMbNamePtr, cb = cbPtr, data = IntPtr.Zero },
                    new NativeUFMbAction { name = IntPtr.Zero,        cb = IntPtr.Zero, data = IntPtr.Zero }
                };

                UF_MB_add_actions(actions);
                Log("UF_MB_add_actions (native) OK.");
            }
            catch (Exception ex)
            {
                Log($"UF_MB_add_actions native failed: {ex.GetType().Name}: {ex.Message}");
                if (_nativeUFMbNamePtr != IntPtr.Zero)
                {
                    Marshal.FreeHGlobal(_nativeUFMbNamePtr);
                    _nativeUFMbNamePtr = IntPtr.Zero;
                }
                _nativeUFMbCb = null;
            }
        }

        // -----------------------------------------------------------------------
        // Browser form
        // -----------------------------------------------------------------------

        private static void ShowBrowserForm(Session nxSession)
        {
            Log("ShowBrowserForm() called.");

            if (SynchronizationContext.Current == null)
            {
                SynchronizationContext.SetSynchronizationContext(
                    new WindowsFormsSynchronizationContext());
                Log("WindowsFormsSynchronizationContext installed.");
            }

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
            var wwwRoot = Path.Combine(
                Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)!, "wwwroot");
            Log("PLM Interface window shown. WwwRoot: " + wwwRoot);
        }
    }

    internal static class StandaloneEntry
    {
        [STAThread]
        internal static void Run()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using var form = new NXBrowserForm(nxSession: null);
            Application.Run(form);
        }
    }
}
