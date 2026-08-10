using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using NXOpen;

namespace NXPLMInterface
{
    // ---------------------------------------------------------------------------
    // PLMBridge
    // ---------------------------------------------------------------------------
    // COM-visible host object that is injected into the WebView2 JavaScript context
    // via CoreWebView2.AddHostObjectToScript("plmBridge", instance).
    //
    // JavaScript calls it as:
    //   await chrome.webview.hostObjects.plmBridge.OpenCADFileInNX(id, path);
    //
    // IMPORTANT: Every method that returns a value must be declared as returning
    // a Task<T> (async) OR be synchronous.  WebView2 host objects support both
    // patterns – we use synchronous here for simplicity.
    // ---------------------------------------------------------------------------

    /// <summary>
    /// Contract interface – allows mocking in tests.
    /// No COM attributes needed on the interface in .NET 8;
    /// WebView2 AddHostObjectToScript uses AutoDual dispatch on the class.
    /// </summary>
    public interface IPLMBridge
    {
        void   OpenCADFileInNX(string fileId, string filePath);
        void   OpenCADFileReadOnlyInNX(string fileId, string filePath);
        bool   IsFileReadOnly(string fullPath);
        string GetCADAttributes();
        void   SetCADAttributes(string jsonAttributes);
        string SaveToCache(string base64Data, string fileName);
        string GetCachedPath(string fileName);
        string ClearCache();
        string GetOpenParts();
        string GetMaterialAttribute();
        string GetMassKg();
        string SetPEBDepartment(string department);
        string GetAssemblyComponentTransforms();
        string GetActivePrtAsBase64();
        string GetPartAsBase64(string fullPath);
        string SavePartAsDsId(string dsId, string revision);
        string GetScreenshotAsBase64();
        string ExportJtAsBase64();
    }

    /// <summary>
    /// Concrete bridge between the WebView2 JavaScript frontend and NX Open.
    /// </summary>
    // ClassInterfaceType.AutoDual: .NET 8 generates IDispatch automatically –
    // required for WebView2 AddHostObjectToScript in .NET Core / .NET 8.
    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.AutoDual)]
    public sealed class PLMBridge : IPLMBridge
    {
        // -----------------------------------------------------------------------
        // PEB API – shared HttpClient (thread-safe, reusable)
        // Uses Windows default credentials (Kerberos/NTLM) – no manual login needed.
        // -----------------------------------------------------------------------

        private const string PebApiBase = "https://rngvm01429.de.bosch.com:8444";

        private static readonly HttpClient _http = CreateHttpClient();

        private static HttpClient CreateHttpClient()
        {
            // net48 defaults to TLS 1.2 via the OS (SchUseStrongCrypto is on by default).
            // Do not override SecurityProtocol – let the OS negotiate the best available version.
            // Do NOT bypass certificate validation; the PEB server's CA cert must be installed
            // in the Windows certificate store (standard enterprise deployment).
            ServicePointManager.Expect100Continue = false;   // avoids a 100ms round-trip on POST

            var handler = new HttpClientHandler
            {
                UseDefaultCredentials = true   // transparent NTLM / Kerberos SSO
            };
            var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(30) };
            client.DefaultRequestHeaders.Accept.Add(
                new MediaTypeWithQualityHeaderValue("application/json"));
            return client;
        }
        // -----------------------------------------------------------------------
        // Private state
        // -----------------------------------------------------------------------

        /// <summary>
        /// Reference to the active NX session – injected via constructor so the
        /// class remains testable outside of NX.
        /// </summary>
        private readonly Session? _nxSession;

        // -----------------------------------------------------------------------
        // Constructor
        // -----------------------------------------------------------------------

        /// <summary>
        /// Creates a new PLMBridge.
        /// </summary>
        /// <param name="nxSession">
        /// Pass the active <see cref="NXOpen.Session"/> when running inside NX.
        /// Pass <c>null</c> to enable standalone / unit-test mode.
        /// </param>
        public PLMBridge(Session? nxSession)
        {
            _nxSession = nxSession;
        }

        // -----------------------------------------------------------------------
        // Public bridge methods – called from JavaScript
        // -----------------------------------------------------------------------

        /// <summary>
        /// Returns the absolute local path of a file in the PEB NX cache if it exists,
        /// or an empty string if it has not been downloaded yet.
        /// </summary>
        public string GetCachedPath(string fileName)
        {
            try
            {
                var safeName = Path.GetFileName(fileName);
                if (string.IsNullOrWhiteSpace(safeName)) return "";
                var path = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    "PEB", "NX", "Cache", safeName);
                return File.Exists(path) ? path : "";
            }
            catch { return ""; }
        }

        /// <summary>
        /// Decodes base64 file data received from JavaScript (FileReader.readAsDataURL)
        /// and saves it to the local PEB NX cache directory.
        /// Cache path: %USERPROFILE%\PEB\NX\
        /// </summary>
        /// <param name="base64Data">Raw base64 string (the part after the data-URL comma).</param>
        /// <param name="fileName">Original filename; directory components are stripped for safety.</param>
        /// <returns>Absolute local path of the written file.</returns>
        public string SaveToCache(string base64Data, string fileName)
        {
            try
            {
                var cacheDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    "PEB", "NX", "Cache");
                Directory.CreateDirectory(cacheDir);

                // Strip any path components to prevent directory traversal
                var safeName = Path.GetFileName(fileName);
                if (string.IsNullOrWhiteSpace(safeName)) safeName = "download.prt";

                var localPath = Path.Combine(cacheDir, safeName);
                var bytes     = Convert.FromBase64String(base64Data);

                // Clear read-only flag if a previous open marked the file as protected
                if (File.Exists(localPath))
                {
                    var attrs = File.GetAttributes(localPath);
                    if (attrs.HasFlag(FileAttributes.ReadOnly))
                        File.SetAttributes(localPath, attrs & ~FileAttributes.ReadOnly);
                }

                File.WriteAllBytes(localPath, bytes);

                Console.WriteLine($"[PLMBridge] SaveToCache: {bytes.Length:N0} bytes → {localPath}");
                return localPath;
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] SaveToCache ERROR: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Deletes all files in the local PEB cache directory.
        /// </summary>
        /// <returns>Short summary string, e.g. "Deleted 7 file(s)".</returns>
        public string ClearCache()
        {
            var cacheDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                "PEB", "NX", "Cache");

            if (!Directory.Exists(cacheDir))
                return "Cache directory does not exist.";

            var files   = Directory.GetFiles(cacheDir);
            int deleted = 0;
            var skipped = new System.Collections.Generic.List<string>();

            foreach (var f in files)
            {
                try
                {
                    File.Delete(f);
                    deleted++;
                }
                catch (Exception ex)
                {
                    // File is likely locked by NX (part currently open) – skip gracefully
                    skipped.Add(Path.GetFileName(f));
                    Console.WriteLine($"[PLMBridge] ClearCache: skipped locked file '{f}': {ex.Message}");
                }
            }

            var msg = $"Deleted {deleted} file(s) from cache.";
            if (skipped.Count > 0)
                msg += $" {skipped.Count} file(s) in use by NX were skipped: {string.Join(", ", skipped)}";

            Console.WriteLine($"[PLMBridge] ClearCache: {msg}");
            return msg;
        }

        /// <summary>
        /// Returns a JSON array of all NX parts that are currently open AND saved to disk.
        /// Parts that have never been saved (no FullPath) are excluded.
        /// Each entry: { fileName, fullPath }
        /// </summary>
        public string GetOpenParts()
        {
            try
            {
                if (_nxSession == null)
                    return "[]";

                // Return only parts that are actively displayed in NX windows.
                // Assembly components that NX auto-loads in the background are never
                // the display part of any window – this naturally excludes them without
                // needing to traverse the assembly tree.
                var seen  = new System.Collections.Generic.HashSet<string>(
                    StringComparer.OrdinalIgnoreCase);
                var parts = new JArray();

                // Active display part (current window)
                var displayPart = _nxSession.Parts.Display;
                if (displayPart != null &&
                    !string.IsNullOrWhiteSpace(displayPart.FullPath) &&
                    seen.Add(displayPart.FullPath))
                {
                    parts.Add(new JObject
                    {
                        ["fileName"] = Path.GetFileName(displayPart.FullPath),
                        ["fullPath"] = displayPart.FullPath
                    });
                }

                // Scan remaining parts: include only those that are also a display-level
                // part (i.e. they appear as display or work in the session root, not as
                // a component child).  We detect this by checking whether the part path
                // starts with the cache directory – parts explicitly saved via this add-in
                // always live there, while foreign assemblies might have their own paths.
                // For robustness we simply skip any part already listed above.
                // Result: components silently auto-loaded from an assembly are excluded.
                foreach (NXOpen.Part p in _nxSession.Parts)
                {
                    if (string.IsNullOrWhiteSpace(p.FullPath)) continue;
                    if (!seen.Add(p.FullPath)) continue; // already added

                    // Only include if it is also a "root" work part (not a component)
                    var workPart = _nxSession.Parts.Work;
                    if (workPart != null &&
                        string.Equals(p.FullPath, workPart.FullPath,
                            StringComparison.OrdinalIgnoreCase))
                    {
                        parts.Add(new JObject
                        {
                            ["fileName"] = Path.GetFileName(p.FullPath),
                            ["fullPath"] = p.FullPath
                        });
                    }
                }

                Console.WriteLine(
                    $"[PLMBridge] GetOpenParts: {parts.Count} displayed part(s) " +
                    $"(of {_nxSession.Parts.ToArray().Length} total in session).");
                return parts.ToString(Formatting.None);
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] GetOpenParts ERROR: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Reads the "Material" attribute from the "Materials" category of the currently
        /// displayed part's Part Properties.  Returns the attribute value, or an empty
        /// string when the attribute is absent or the part has no attributes at all.
        /// </summary>
        public string GetMaterialAttribute()
        {
            try
            {
                if (_nxSession == null) return "";
                var part = _nxSession.Parts.Display ?? _nxSession.Parts.Work;
                if (part == null) return "";

                // -- Pass 1: part-level user attributes --
                var partAttrs = part.GetUserAttributes();
                Console.WriteLine($"[PLMBridge] '{part.Name}': {partAttrs.Length} part-level attribute(s)");
                foreach (var a in partAttrs)
                    Console.WriteLine($"  [Part] Title='{a.Title}'  Cat='{a.Category}'  Type={a.Type}  Val='{a.StringValue}'");

                foreach (var attr in partAttrs)
                    if (string.Equals(attr.Title, "Material", StringComparison.OrdinalIgnoreCase))
                        return attr.StringValue ?? "";

                // -- Pass 2: body-level user attributes --
                // In NX the Material attribute is often set on the Solid Body, not the Part.
                int bodyIdx = 0;
                foreach (NXOpen.Body body in part.Bodies)
                {
                    var bodyAttrs = body.GetUserAttributes();
                    Console.WriteLine($"[PLMBridge] Body[{bodyIdx++}]: {bodyAttrs.Length} body-level attribute(s)");
                    foreach (var a in bodyAttrs)
                        Console.WriteLine($"  [Body] Title='{a.Title}'  Cat='{a.Category}'  Type={a.Type}  Val='{a.StringValue}'");

                    foreach (var attr in bodyAttrs)
                        if (string.Equals(attr.Title, "Material", StringComparison.OrdinalIgnoreCase))
                            return attr.StringValue ?? "";
                }

                // -- Pass 3: physical materials actually in use --
                // GetUsedMaterials() returns only materials assigned to solid bodies,
                // ignoring library entries that were imported but never applied.
                try
                {
                    var usedMaterials = part.MaterialManager.PhysicalMaterials.GetUsedMaterials();
                    Console.WriteLine($"[PLMBridge] Physical materials in use: {usedMaterials.Length}");
                    foreach (var mat in usedMaterials)
                        Console.WriteLine($"  [PhysMat in use] Name='{mat.Name}'");

                    if (usedMaterials.Length > 0)
                        return usedMaterials[0].Name ?? "";

                    Console.WriteLine("[PLMBridge] No physical materials in use.");
                }
                catch (Exception physEx)
                {
                    Console.WriteLine($"[PLMBridge] PhysicalMaterial read error: {physEx.Message}");
                }

                Console.WriteLine("[PLMBridge] 'Material' not found via user attributes or physical material system.");
                return "";
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] GetMaterialAttribute ERROR: {ex.Message}");
                return "";
            }
        }

        /// <summary>
        /// Calculates the total mass of all solid bodies in the currently displayed NX part
        /// and returns the value in kilograms as a decimal string (4 decimal places).
        /// Returns an empty string when no session, no part, or no solid bodies are found.
        /// </summary>
        public string GetMassKg()
        {
            try
            {
                if (_nxSession == null) return "";
                var part = _nxSession.Parts.Display ?? _nxSession.Parts.Work;
                if (part == null) return "";

                var bodies = new System.Collections.Generic.List<NXOpen.Body>();
                foreach (NXOpen.Body b in part.Bodies)
                    bodies.Add(b);

                if (bodies.Count == 0)
                {
                    Console.WriteLine("[PLMBridge] GetMassKg: no bodies in part.");
                    return "";
                }

                // Units array: [Area, Volume, Mass, Length, Weight]
                // Only the mass slot (index 2) needs to be specified as kg.
                // MeasureManager and UnitCollection live on BasePart, not on Session.
                var units = new NXOpen.Unit[5];
                try { units[2] = part.UnitCollection.FindObject("Kilogram"); }
                catch { Console.WriteLine("[PLMBridge] GetMassKg: 'Kilogram' unit not found – using part default."); }

                var measure = part.MeasureManager.NewMassProperties(units, 0.99, bodies.ToArray());
                double massKg = measure.Mass;
                Console.WriteLine($"[PLMBridge] GetMassKg: {massKg:F4} kg ({bodies.Count} body/bodies)");

                return massKg.ToString("F3", System.Globalization.CultureInfo.InvariantCulture);
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] GetMassKg ERROR: {ex.Message}");
                return "";
            }
        }

        /// <summary>
        /// Writes the PEB department value to the currently displayed NX part
        /// as a string attribute "PEB_Department" in the "PEB Interface" category.
        /// Creates the attribute if it does not exist; overwrites if it does.
        /// Returns a diagnostic string visible in the JS activity log.
        /// </summary>
        public string SetPEBDepartment(string department)
        {
            try
            {
                if (_nxSession == null)
                    return "FEHLER: kein NX-Session-Objekt.";

                // Display part = the top-level part visible to the user.
                var part = _nxSession.Parts.Display ?? _nxSession.Parts.Work;
                if (part == null)
                    return "FEHLER: kein Part in der NX-Sitzung.";

                Console.WriteLine(
                    $"[PLMBridge] SetPEBDepartment: Part='{part.Name}', Wert='{department}'");

                var info = new NXObject.AttributeInformation
                {
                    Title       = "PEB_Department",
                    Category    = "PEB Interface",
                    Type        = NXObject.AttributeType.String,
                    StringValue = department ?? ""
                };
                part.SetUserAttribute(info, Update.Option.Now);

                // Read back to verify the write succeeded.
                bool verified = false;
                foreach (var a in part.GetUserAttributes())
                {
                    if (string.Equals(a.Title, "PEB_Department",
                            StringComparison.OrdinalIgnoreCase))
                    {
                        Console.WriteLine(
                            $"[PLMBridge] SetPEBDepartment: OK – " +
                            $"Title='{a.Title}', Cat='{a.Category}', Val='{a.StringValue}'");
                        verified = true;
                        break;
                    }
                }

                if (!verified)
                {
                    Console.WriteLine("[PLMBridge] SetPEBDepartment: Attribut nach dem Schreiben NICHT gefunden.");
                    return $"Attribut geschrieben, aber Verifikation fehlgeschlagen (Part: '{part.Name}').";
                }

                return $"OK – Part='{part.Name}'";
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] SetPEBDepartment ERROR: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Traverses the complete assembly tree of the currently displayed part and
        /// returns position and orientation of every component relative to the
        /// top-level assembly origin.
        ///
        /// Each entry: { depth, path, name, fileName,
        ///               x, y, z,
        ///               iX,iY,iZ,  jX,jY,jZ,  kX,kY,kZ }
        ///
        /// XYZ  = translation of the component origin in assembly coordinates (mm).
        /// I/J/K = direction cosines of the component's X/Y/Z axes in assembly space.
        /// </summary>
        public string GetAssemblyComponentTransforms()
        {
            try
            {
                if (_nxSession == null) return "[]";
                var part = _nxSession.Parts.Display ?? _nxSession.Parts.Work;
                if (part == null) return "[]";

                var result   = new JArray();
                var rootComp = part.ComponentAssembly?.RootComponent;
                if (rootComp == null)
                {
                    Console.WriteLine("[PLMBridge] GetAssemblyComponentTransforms: kein Assembly (RootComponent ist null).");
                    return "[]";
                }

                var topLevel = rootComp.GetChildren();
                if (topLevel == null || topLevel.Length == 0)
                {
                    Console.WriteLine("[PLMBridge] GetAssemblyComponentTransforms: Assembly hat keine Kinder.");
                    return "[]";
                }

                CollectComponents(topLevel, result, depth: 0, parentPath: "");

                Console.WriteLine(
                    $"[PLMBridge] GetAssemblyComponentTransforms: {result.Count} Komponente(n) gesamt.");
                return result.ToString(Formatting.None);
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] GetAssemblyComponentTransforms ERROR: {ex.Message}");
                throw;
            }
        }

        /// <summary>Recursively collects component transforms into <paramref name="result"/>.</summary>
        private static void CollectComponents(
            NXOpen.Assemblies.Component[] components,
            JArray result,
            int depth,
            string parentPath)
        {
            if (depth > 20) return; // guard against circular references

            foreach (var comp in components)
            {
                // Position and orientation in the top-level assembly coordinate system.
                // NX Open returns absolute coordinates even for nested components.
                NXOpen.Point3d  origin;
                NXOpen.Matrix3x3 orient;
                comp.GetPosition(out origin, out orient);

                string compName  = comp.Name ?? "";
                string fileName  = "";
                try
                {
                    if (comp.Prototype is NXOpen.Part proto)
                        fileName = Path.GetFileName(proto.FullPath ?? "");
                }
                catch { /* component not fully loaded */ }

                string path = string.IsNullOrEmpty(parentPath)
                    ? compName
                    : parentPath + "/" + compName;

                result.Add(new JObject
                {
                    ["depth"]    = depth,
                    ["path"]     = path,
                    ["name"]     = compName,
                    ["fileName"] = fileName,
                    // Translation (mm)
                    ["x"] = Math.Round(origin.X, 3),
                    ["y"] = Math.Round(origin.Y, 3),
                    ["z"] = Math.Round(origin.Z, 3),
                    // I-vector  = component's X-axis direction in assembly space
                    ["iX"] = Math.Round(orient.Xx, 6),
                    ["iY"] = Math.Round(orient.Xy, 6),
                    ["iZ"] = Math.Round(orient.Xz, 6),
                    // J-vector  = component's Y-axis direction
                    ["jX"] = Math.Round(orient.Yx, 6),
                    ["jY"] = Math.Round(orient.Yy, 6),
                    ["jZ"] = Math.Round(orient.Yz, 6),
                    // K-vector  = component's Z-axis direction
                    ["kX"] = Math.Round(orient.Zx, 6),
                    ["kY"] = Math.Round(orient.Zy, 6),
                    ["kZ"] = Math.Round(orient.Zz, 6)
                });

                // Recurse into sub-assembly children
                try
                {
                    var children = comp.GetChildren();
                    if (children?.Length > 0)
                        CollectComponents(children, result, depth + 1, path);
                }
                catch { /* leaf component or children not accessible */ }
            }
        }

        /// <summary>
        /// Reads the NX part at <paramref name="fullPath"/> from disk and returns it as a
        /// base64-encoded JSON payload: { fileName, base64, fullPath, sizeBytes }.
        /// </summary>
        public string GetPartAsBase64(string fullPath)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(fullPath))
                    throw new ArgumentException("fullPath must not be empty.", nameof(fullPath));
                if (!File.Exists(fullPath))
                    throw new InvalidOperationException($"Part file not found at: {fullPath}");

                var fileName = Path.GetFileName(fullPath);
                var bytes    = File.ReadAllBytes(fullPath);
                var base64   = Convert.ToBase64String(bytes);

                Console.WriteLine($"[PLMBridge] GetPartAsBase64: '{fullPath}' ({bytes.Length:N0} bytes)");

                return JsonConvert.SerializeObject(new
                {
                    fileName,
                    base64,
                    fullPath,
                    sizeBytes = bytes.Length
                });
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] GetPartAsBase64 ERROR: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Reads the currently displayed NX part from disk and returns it as a
        /// base64-encoded JSON payload so the JS frontend can upload it to PEB.
        /// The part must already be saved to disk in NX before calling this.
        /// </summary>
        public string GetActivePrtAsBase64()
        {
            try
            {
                if (_nxSession == null)
                    throw new InvalidOperationException("No NX session available.");

                var displayPart = _nxSession.Parts.Display;
                if (displayPart == null)
                    throw new InvalidOperationException(
                        "No part is currently displayed in NX. Open or create a part first.");

                var fullPath = displayPart.FullPath;
                if (string.IsNullOrWhiteSpace(fullPath))
                    throw new InvalidOperationException(
                        "The active part has not been saved to disk yet. Please save it in NX first (Ctrl+S).");
                if (!File.Exists(fullPath))
                    throw new InvalidOperationException($"Part file not found at: {fullPath}");

                var fileName  = Path.GetFileName(fullPath);
                var bytes     = File.ReadAllBytes(fullPath);
                var base64    = Convert.ToBase64String(bytes);

                Console.WriteLine(
                    $"[PLMBridge] GetActivePrtAsBase64: '{fullPath}' ({bytes.Length:N0} bytes)");

                return Newtonsoft.Json.JsonConvert.SerializeObject(new
                {
                    fileName,
                    base64,
                    fullPath,
                    sizeBytes = bytes.Length
                });
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] GetActivePrtAsBase64 ERROR: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Saves the currently displayed NX part under a new name ({dsId}.prt) inside
        /// the PEB cache directory, then makes that file the active part in NX.
        /// This is called after a successful PEB upload so that subsequent saves
        /// automatically target the correct DS ID.
        /// </summary>
        /// <param name="dsId">Design ID, e.g. "DS00000001". Must match ^DS\d+$.</param>
        /// <param name="revision">Revision string, e.g. "01". Sanitised; only alphanumerics and hyphens kept.</param>
        /// <returns>Absolute path of the newly saved file.</returns>
        public string SavePartAsDsId(string dsId, string revision)
        {
            try
            {
                // Validate format – prevents path traversal
                if (string.IsNullOrWhiteSpace(dsId) ||
                    !System.Text.RegularExpressions.Regex.IsMatch(dsId, @"^DS\d+$"))
                    throw new ArgumentException($"Invalid design ID: '{dsId}'", nameof(dsId));

                // Sanitise revision: keep only alphanumeric and hyphen, replace everything else
                var safeRev = System.Text.RegularExpressions.Regex
                    .Replace(revision ?? "01", @"[^A-Za-z0-9\-]", "_");
                if (string.IsNullOrWhiteSpace(safeRev)) safeRev = "01";

                if (_nxSession == null)
                    throw new InvalidOperationException("No NX session available.");

                var displayPart = _nxSession.Parts.Display;
                if (displayPart == null)
                    throw new InvalidOperationException("No part is currently displayed in NX.");

                var cacheDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    "PEB", "NX", "Cache");
                Directory.CreateDirectory(cacheDir);

                var newPath = Path.Combine(cacheDir, $"{dsId}_{safeRev}.prt");

                Console.WriteLine($"[PLMBridge] SavePartAsDsId: saving '{displayPart.FullPath}' → '{newPath}'");
                displayPart.SaveAs(newPath);
                Console.WriteLine($"[PLMBridge] SavePartAsDsId: done.");

                return newPath;
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] SavePartAsDsId ERROR: {ex.Message}");
                throw;
            }
        }

        // -----------------------------------------------------------------------
        // NX view export (screenshot / thumbnail)
        // -----------------------------------------------------------------------

        /// <summary>
        /// Captures the active NX 3D graphics area using NX's native
        /// <c>File → Export → Image</c> API (<see cref="NXOpen.Gateway.ImageExportBuilder"/>)
        /// and returns the result as a base64-encoded JPEG string.
        /// Works regardless of window focus, occlusion, or minimized state because
        /// NX renders the viewport directly into a temp file.
        /// </summary>
        public string GetScreenshotAsBase64()
        {
            try
            {
                if (_nxSession == null)
                    throw new InvalidOperationException("No NX session available.");

                var displayPart = _nxSession.Parts.Display;
                if (displayPart == null)
                    throw new InvalidOperationException("No part is currently displayed in NX.");

                var tmpFile = Path.Combine(Path.GetTempPath(),
                    $"nxpeb_thumb_{Guid.NewGuid():N}.jpg");

                // displayPart.Views.CreateImageExportBuilder() → NX "File → Export → Image"
                var builder = displayPart.Views.CreateImageExportBuilder();
                try
                {
                    builder.FileName     = tmpFile;
                    builder.FileFormat   =
                        NXOpen.Gateway.ImageExportBuilder.FileFormats.Jpg;
                    builder.DeviceWidth  = 1280;
                    builder.DeviceHeight = 720;
                    builder.RegionMode   = false;   // capture full graphics area
                    builder.Commit();
                }
                finally
                {
                    builder.Destroy();
                }

                if (!File.Exists(tmpFile))
                    throw new InvalidOperationException(
                        "NX image export completed but produced no output file.");

                try
                {
                    var bytes = File.ReadAllBytes(tmpFile);
                    Console.WriteLine(
                        $"[PLMBridge] GetScreenshotAsBase64: {bytes.Length:N0} bytes JPEG " +
                        $"(NX ImageExportBuilder, 1280x720)");
                    return Convert.ToBase64String(bytes);
                }
                finally
                {
                    File.Delete(tmpFile);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] GetScreenshotAsBase64 ERROR: {ex.Message}");
                throw;
            }
        }

        // -----------------------------------------------------------------------
        // JT export
        // -----------------------------------------------------------------------

        /// <summary>
        /// Exports the currently displayed NX part/assembly as a monolithic JT file
        /// via NX Open's <see cref="NXOpen.JtCreator"/> and returns it base64-encoded.
        /// Equivalent to NX "File → Export → JT".
        /// </summary>
        public string ExportJtAsBase64()
        {
            try
            {
                if (_nxSession == null)
                    throw new InvalidOperationException("No NX session available.");

                var displayPart = _nxSession.Parts.Display;
                if (displayPart == null)
                    throw new InvalidOperationException("No part is currently displayed in NX.");

                // NX treats OutputJtFile as an output DIRECTORY (not an exact file path).
                // Create a unique temp subfolder so we can find the resulting .jt file
                // regardless of how NX names it internally.
                var tmpDir = Path.Combine(Path.GetTempPath(),
                    $"nxpeb_jt_{Guid.NewGuid():N}");
                Directory.CreateDirectory(tmpDir);

                try
                {
                    // _nxSession.PvtransManager.CreateJtCreator() → NX "File → Export → JT"
                    var creator = _nxSession.PvtransManager.CreateJtCreator();
                    try
                    {
                        // Point OutputJtFile at the temp directory (NX writes
                        // "{partname}.jt" into whatever directory this specifies).
                        creator.OutputJtFile    = tmpDir;
                        creator.JtWrite         = NXOpen.JtCreator.FileWrite.All;
                        // PerPart is compatible with writeWhichFiles=JTPARTS.
                        // Monolithic causes WARNING 2543 (incompatible with JTPARTS).
                        creator.JtfileStructure = NXOpen.JtCreator.FileStructure.PerPart;
                        creator.JtParts         = true;
                        creator.Commit();
                    }
                    finally
                    {
                        creator.Destroy();
                    }

                    // Find whatever .jt file NX created in the temp directory
                    var jtFiles = Directory.GetFiles(tmpDir, "*.jt",
                        SearchOption.AllDirectories);
                    if (jtFiles.Length == 0)
                        throw new InvalidOperationException(
                            "JT export completed but no .jt file was found in the output directory.");

                    // For assemblies with multiple JT files, take the largest
                    // (which is typically the top-level / monolithic representation).
                    string best = jtFiles[0];
                    long   bestLen = 0;
                    foreach (var f in jtFiles)
                    {
                        var len = new FileInfo(f).Length;
                        if (len > bestLen) { bestLen = len; best = f; }
                    }

                    var bytes = File.ReadAllBytes(best);
                    Console.WriteLine(
                        $"[PLMBridge] ExportJtAsBase64: {bytes.Length:N0} bytes JT " +
                        $"({jtFiles.Length} file(s), using \"{ Path.GetFileName(best) }\")");
                    return Convert.ToBase64String(bytes);
                }
                finally
                {
                    try { Directory.Delete(tmpDir, recursive: true); } catch { /* best-effort */ }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] ExportJtAsBase64 ERROR: {ex.Message}");
                throw;
            }
        }

        /// <summary>Helper: returns first non-null string value from the given JToken keys.</summary>
        private static string? Str(JToken token, params string[] keys)
        {
            foreach (var key in keys)
            {
                var val = token[key];
                if (val != null && val.Type != JTokenType.Null)
                    return val.Value<string>();
            }
            return null;
        }

        /// <summary>
        /// Simulates downloading a PLM file to the local cache and opens it in NX.
        /// </summary>
        /// <param name="fileId">PLM document identifier (e.g. "PART-00042").</param>
        /// <param name="filePath">
        /// Absolute path to the locally cached NX part file (*.prt).
        /// </param>
        public void OpenCADFileInNX(string fileId, string filePath)
        {
            try
            {
                // --- Validation ------------------------------------------------
                if (string.IsNullOrWhiteSpace(fileId))
                    throw new ArgumentException("fileId must not be empty.", nameof(fileId));
                if (string.IsNullOrWhiteSpace(filePath))
                    throw new ArgumentException("filePath must not be empty.", nameof(filePath));

                // --- Simulate download / cache hit -----------------------------
                // In a real implementation this would call the PLM REST API,
                // download the file to a temp folder and verify the checksum.
                Console.WriteLine($"[PLMBridge] Cache hit: file '{fileId}' is available at '{filePath}'.");

                // --- Open the part in NX Open ----------------------------------
                if (_nxSession != null)
                {
                    // Check if the part is already loaded in the session.
                    // NX throws "File already exists" when calling OpenActiveDisplay
                    // on a part that is already open – in that case just activate it.
                    NXOpen.Part? alreadyOpen = null;
                    foreach (NXOpen.Part p in _nxSession.Parts)
                    {
                        if (string.Equals(p.FullPath, filePath, StringComparison.OrdinalIgnoreCase))
                        {
                            alreadyOpen = p;
                            break;
                        }
                    }

                    if (alreadyOpen != null)
                    {
                        Console.WriteLine($"[PLMBridge] Part already open – activating '{filePath}'.");
                        _nxSession.Parts.SetActiveDisplay(
                            alreadyOpen,
                            DisplayPartOption.AllowAdditional,
                            PartDisplayPartWorkPartOption.SameAsDisplay,
                            out PartLoadStatus activateStatus);
                        activateStatus?.Dispose();
                    }
                    else
                    {
                        var openOptions = _nxSession.Parts.OpenActiveDisplay(
                            filePath,
                            DisplayPartOption.AllowAdditional,
                            out PartLoadStatus loadStatus);

                        using (loadStatus)
                        {
                            Console.WriteLine($"[PLMBridge] NX Open: part '{filePath}' loaded. " +
                                              $"Status = {loadStatus.NumberUnloadedParts} unloaded parts.");
                        }
                    }
                }
                else
                {
                    // Standalone / unit-test mode – no NX session available
                    Console.WriteLine($"[PLMBridge] Standalone mode: would open '{filePath}' in NX.");
                }
            }
            catch (Exception ex)
            {
                // Log and re-throw so that the JS promise is rejected with a
                // meaningful error message visible in the browser DevTools console.
                Console.WriteLine($"[PLMBridge] ERROR in OpenCADFileInNX: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Sets the file-system read-only flag on <paramref name="filePath"/> so that
        /// NX recognises it as write-protected when loading, then opens it via
        /// <see cref="OpenCADFileInNX"/>.  The flag is preserved after NX opens
        /// the file, blocking any accidental overwrite of the cached copy.
        /// </summary>
        public void OpenCADFileReadOnlyInNX(string fileId, string filePath)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(filePath))
                    throw new ArgumentException("filePath must not be empty.", nameof(filePath));

                if (File.Exists(filePath))
                {
                    var attrs = File.GetAttributes(filePath);
                    if (!attrs.HasFlag(FileAttributes.ReadOnly))
                    {
                        File.SetAttributes(filePath, attrs | FileAttributes.ReadOnly);
                        Console.WriteLine($"[PLMBridge] OpenCADFileReadOnlyInNX: set ReadOnly on '{filePath}'.");
                    }
                }

                OpenCADFileInNX(fileId, filePath);
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] ERROR in OpenCADFileReadOnlyInNX: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Returns <c>true</c> if the file at <paramref name="fullPath"/> has the
        /// file-system read-only attribute set.  Used by the JS frontend to gate
        /// the "Save to PEB" action.
        /// </summary>
        public bool IsFileReadOnly(string fullPath)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(fullPath) || !File.Exists(fullPath))
                    return false;
                return File.GetAttributes(fullPath).HasFlag(FileAttributes.ReadOnly);
            }
            catch
            {
                return false;
            }
        }

        /// <summary>
        /// Returns a JSON string with dummy CAD attributes for the currently
        /// active NX part.  In production this would read NX user attributes.
        /// </summary>
        /// <returns>JSON-serialised <see cref="CadAttributes"/> object.</returns>
        public string GetCADAttributes()
        {
            try
            {
                CadAttributes attributes;

                if (_nxSession?.Parts.Work != null)
                {
                    // Read real NX user attributes from the work part
                    var workPart = _nxSession.Parts.Work;
                    attributes = new CadAttributes
                    {
                        PartNumber   = GetNXAttribute(workPart, "PARTNUMBER",   "UNKNOWN"),
                        Description  = GetNXAttribute(workPart, "DESCRIPTION",  "No description"),
                        Revision     = GetNXAttribute(workPart, "REVISION",     "A"),
                        Material     = GetNXAttribute(workPart, "MATERIAL",      ""),
                        LastModified = DateTime.UtcNow.ToString("o")
                    };
                }
                else
                {
                    // Standalone / demo mode – return dummy data
                    attributes = new CadAttributes
                    {
                        PartNumber   = "PRT-00042",
                        Description  = "Gehäusedeckel Pumpeneinheit",
                        Revision     = "B",
                        Material     = "AlSi10Mg",
                        LastModified = "2026-07-08T00:00:00Z"
                    };
                }

                return JsonConvert.SerializeObject(attributes, Formatting.Indented);
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] ERROR in GetCADAttributes: {ex.Message}");
                throw;
            }
        }

        /// <summary>
        /// Receives modified CAD attributes from the UI and writes them back to
        /// the active NX part (or logs them in standalone mode).
        /// </summary>
        /// <param name="jsonAttributes">JSON string matching <see cref="CadAttributes"/>.</param>
        public void SetCADAttributes(string jsonAttributes)
        {
            try
            {
                if (string.IsNullOrWhiteSpace(jsonAttributes))
                    throw new ArgumentException("jsonAttributes must not be empty.", nameof(jsonAttributes));

                var attributes = JsonConvert.DeserializeObject<CadAttributes>(jsonAttributes)
                    ?? throw new InvalidOperationException("Deserialisation returned null.");

                Console.WriteLine("[PLMBridge] SetCADAttributes received:");
                Console.WriteLine($"  PartNumber  : {attributes.PartNumber}");
                Console.WriteLine($"  Description : {attributes.Description}");
                Console.WriteLine($"  Revision    : {attributes.Revision}");
                Console.WriteLine($"  Material    : {attributes.Material}");

                if (_nxSession?.Parts.Work != null)
                {
                    var workPart = _nxSession.Parts.Work;
                    SetNXAttribute(workPart, "PARTNUMBER",  attributes.PartNumber);
                    SetNXAttribute(workPart, "DESCRIPTION", attributes.Description);
                    SetNXAttribute(workPart, "REVISION",    attributes.Revision);
                    SetNXAttribute(workPart, "MATERIAL",    attributes.Material);

                    Console.WriteLine("[PLMBridge] Attributes written to NX work part.");
                }
                else
                {
                    Console.WriteLine("[PLMBridge] Standalone mode: attributes NOT written to NX.");
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] ERROR in SetCADAttributes: {ex.Message}");
                throw;
            }
        }

        // -----------------------------------------------------------------------
        // Private NX Open helpers
        // -----------------------------------------------------------------------

        private static string GetNXAttribute(Part part, string name, string fallback)
        {
            try
            {
                var attr = part.GetUserAttribute(name, NXObject.AttributeType.String, -1);
                return attr.StringValue ?? fallback;
            }
            catch
            {
                return fallback;
            }
        }

        private static void SetNXAttribute(Part part, string name, string? value)
        {
            if (value is null) return;

            var info = new NXObject.AttributeInformation
            {
                Title       = name,
                Type        = NXObject.AttributeType.String,
                StringValue = value
            };

            part.SetUserAttribute(info, Update.Option.Now);
        }
    }

    // ---------------------------------------------------------------------------
    // Data Transfer Object
    // ---------------------------------------------------------------------------

    /// <summary>
    /// Plain DTO for CAD part attributes – serialised to/from JSON by the bridge.
    /// </summary>
    public sealed class CadAttributes
    {
        [JsonProperty("partNumber")]
        public string PartNumber { get; set; } = string.Empty;

        [JsonProperty("description")]
        public string Description { get; set; } = string.Empty;

        [JsonProperty("revision")]
        public string Revision { get; set; } = string.Empty;

        [JsonProperty("material")]
        public string Material { get; set; } = string.Empty;

        [JsonProperty("lastModified")]
        public string LastModified { get; set; } = string.Empty;
    }
}
