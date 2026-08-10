using System;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using NXOpen;

namespace NXPLMInterface
{
    // ---------------------------------------------------------------------------
    // NXEmbeddedBrowser
    // ---------------------------------------------------------------------------
    // A WinForms UserControl that hosts a Microsoft WebView2 (Chromium-based)
    // browser and injects the PLMBridge COM host object so that JavaScript code
    // can call C# methods directly.
    //
    // Embedding in NX:
    //   NXOpen does not ship a built-in WinForms host.  The recommended approach
    //   is to create a standalone System.Windows.Forms.Form and show it as a
    //   modeless dialog from the NX Add-In (see NXStartup.cs).
    // ---------------------------------------------------------------------------

    public sealed class NXEmbeddedBrowser : UserControl
    {
        // -----------------------------------------------------------------------
        // Fields
        // -----------------------------------------------------------------------

        private readonly WebView2    _webView;
        private readonly PLMBridge   _bridge;

        /// <summary>
        /// Folder where index.html and app.js live – resolved relative to THIS
        /// assembly's location, not the process base directory (which in NX points
        /// to the NX installation folder, not the add-in folder).
        /// </summary>
        private static readonly string WwwRootPath =
            Path.Combine(
                Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)!,
                "wwwroot");

        // -----------------------------------------------------------------------
        // Constructor
        // -----------------------------------------------------------------------

        /// <param name="nxSession">
        /// Active NX session – passed through to <see cref="PLMBridge"/>.
        /// May be <c>null</c> when testing outside of NX.
        /// </param>
        public NXEmbeddedBrowser(Session? nxSession)
        {
            _bridge  = new PLMBridge(nxSession);
            _webView = new WebView2
            {
                Dock = DockStyle.Fill
            };

            Controls.Add(_webView);

            // Ensure async continuations (await) return to THIS thread (NX UI thread).
            // NX never calls Application.Run(), so no WindowsFormsSynchronizationContext
            // is installed by default.  Without it, awaited code continues on a ThreadPool
            // (MTA) thread and all WinForms control access throws cross-thread exceptions.
            if (SynchronizationContext.Current == null)
                SynchronizationContext.SetSynchronizationContext(
                    new WindowsFormsSynchronizationContext());

            InitializeAsync();
        }

        // -----------------------------------------------------------------------
        // Initialisation
        // -----------------------------------------------------------------------

        private async void InitializeAsync()
        {
            try
            {
                // ----------------------------------------------------------------
                // 1. WebView2 runtime options
                //    By default WebView2 uses a shared user-data folder in %TEMP%.
                //    Override to a deterministic location inside the NX add-in dir.
                // ----------------------------------------------------------------
                var userDataFolder = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "NXPLMInterface", "WebView2Cache");

                var env = await CoreWebView2Environment.CreateAsync(
                    browserExecutableFolder: null,   // use installed WebView2 runtime
                    userDataFolder:          userDataFolder,
                    options: new CoreWebView2EnvironmentOptions
                    {
                        // --disable-web-security: still required because the JS frontend makes
                        //   fetch() calls directly to the PEB API and the server does not send
                        //   CORS headers for our virtual origin.  TODO: remove once all API calls
                        //   are proxied through PLMBridge (C# HttpClient).
                        // --auth-server-whitelist: enables transparent NTLM/Kerberos SSO for
                        //   fetch() calls to the PEB host – no credential dialog.
                        AdditionalBrowserArguments =
                            "--disable-web-security " +
                            "--auth-server-whitelist=rngvm01429.de.bosch.com " +
                            "--auth-negotiate-delegate-whitelist=rngvm01429.de.bosch.com"
                    });

                await _webView.EnsureCoreWebView2Async(env);

                // ----------------------------------------------------------------
                // 2. Security settings
                //    Restrict navigation to same-origin (file:// or localhost).
                // ----------------------------------------------------------------
                _webView.CoreWebView2.Settings.IsScriptEnabled               = true;
                _webView.CoreWebView2.Settings.AreDefaultScriptDialogsEnabled = false;
                _webView.CoreWebView2.Settings.IsWebMessageEnabled            = true;

                // Block navigation away from the app root (defence in depth)
                _webView.CoreWebView2.NavigationStarting += OnNavigationStarting;

                // ----------------------------------------------------------------
                // 3. Inject PLMBridge as a host object accessible from JavaScript
                //    JS usage: chrome.webview.hostObjects.plmBridge.MethodName(...)
                // ----------------------------------------------------------------
                _webView.CoreWebView2.AddHostObjectToScript("plmBridge", _bridge);

                // ----------------------------------------------------------------
                // 4. Map a virtual hostname to the wwwroot folder so the frontend
                //    is served as https://pebplm.internal/ instead of file://.
                //    This gives the page a stable, predictable origin and removes
                //    the need for --allow-file-access-from-files.
                // ----------------------------------------------------------------
                if (!File.Exists(Path.Combine(WwwRootPath, "index.html")))
                    throw new FileNotFoundException(
                        $"Frontend not found. Expected: {Path.Combine(WwwRootPath, "index.html")}");

                _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                    "pebplm.internal",
                    WwwRootPath,
                    CoreWebView2HostResourceAccessKind.Allow);

                _webView.CoreWebView2.Navigate("https://pebplm.internal/index.html");

                Console.WriteLine($"[NXEmbeddedBrowser] WebView2 navigated to https://pebplm.internal/ (wwwroot: {WwwRootPath})");
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[NXEmbeddedBrowser] Initialisation error: {ex.Message}");
                MessageBox.Show(
                    $"WebView2 konnte nicht initialisiert werden:\n\n{ex.Message}",
                    "PEB – PLM Interface",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
        }

        // -----------------------------------------------------------------------
        // Navigation guard
        // -----------------------------------------------------------------------

        private void OnNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
        {
            // Allow: virtual frontend host, localhost (dev), and the PEB API
            if (!e.Uri.StartsWith("https://pebplm.internal",             StringComparison.OrdinalIgnoreCase) &&
                !e.Uri.StartsWith("http://localhost",                     StringComparison.OrdinalIgnoreCase) &&
                !e.Uri.StartsWith("https://localhost",                    StringComparison.OrdinalIgnoreCase) &&
                !e.Uri.StartsWith("https://rngvm01429.de.bosch.com:8444", StringComparison.OrdinalIgnoreCase))
            {
                Console.WriteLine($"[NXEmbeddedBrowser] Blocked navigation to: {e.Uri}");
                e.Cancel = true;
            }
        }

        // -----------------------------------------------------------------------
        // Dispose
        // -----------------------------------------------------------------------

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _webView.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    // ---------------------------------------------------------------------------
    // NXBrowserForm
    // ---------------------------------------------------------------------------
    // Thin wrapper Form that hosts the NXEmbeddedBrowser UserControl.
    // NXStartup.cs shows this form as a modeless dialog.
    // ---------------------------------------------------------------------------

    public sealed class NXBrowserForm : Form
    {
        private readonly NXEmbeddedBrowser _browser;

        public NXBrowserForm(Session? nxSession)
        {
            Text            = "PEB – PLM Interface";
            Width           = 1100;
            Height          = 780;
            MinimumSize     = new System.Drawing.Size(800, 600);
            StartPosition   = FormStartPosition.CenterScreen;

            _browser = new NXEmbeddedBrowser(nxSession) { Dock = DockStyle.Fill };
            Controls.Add(_browser);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
                _browser.Dispose();
            base.Dispose(disposing);
        }
    }
}
