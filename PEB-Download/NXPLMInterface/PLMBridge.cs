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
        string GetCADAttributes();
        void   SetCADAttributes(string jsonAttributes);
        string SearchDesigns(string designId);
        string SaveToCache(string base64Data, string fileName);
        string GetCachedPath(string fileName);
        string ClearCache();
        string GetActivePrtAsBase64();
        string SavePartAsDsId(string dsId);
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
            // .NET Framework 4.8: ServicePointManager controls TLS and cert validation
            // globally for the WinHttp stack used by HttpClientHandler.
            ServicePointManager.SecurityProtocol =
                SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
            ServicePointManager.ServerCertificateValidationCallback = (_, _, _, _) => true;
            ServicePointManager.Expect100Continue = false;

            var handler = new HttpClientHandler
            {
                UseDefaultCredentials = true,
                // Also set the handler-level callback (used on .NET Core / .NET 5+)
                ServerCertificateCustomValidationCallback = (_, _, _, _) => true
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
        /// Searches the PEB database for a design and returns all its revisions
        /// as a JSON array ready for the frontend table.
        /// Runs via HttpClient (Windows credentials) – no CORS issue.
        /// </summary>
        /// <returns>
        /// JSON array of row objects, or {"error":"..."} on failure, or "[]" if not found.
        /// </returns>
        public string SearchDesigns(string designId)
        {
            if (string.IsNullOrWhiteSpace(designId))
                return "[]";

            try
            {
                // ---- 1. Design laden -----------------------------------------
                var designUrl = $"{PebApiBase}/api/v1/designs/{Uri.EscapeDataString(designId.Trim())}";
                Console.WriteLine($"[PLMBridge] SearchDesigns: GET {designUrl}");

                var designResp = _http.GetAsync(designUrl).GetAwaiter().GetResult();

                if (designResp.StatusCode == HttpStatusCode.NotFound)
                    return "[]";

                if (!designResp.IsSuccessStatusCode)
                    throw new Exception($"GET designs: HTTP {(int)designResp.StatusCode}");

                var designJson = designResp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                var design     = JObject.Parse(designJson);

                // ---- 2. Revisionen laden -------------------------------------
                var revUrl = $"{PebApiBase}/api/v1/designs/{Uri.EscapeDataString(designId.Trim())}/revisions";
                Console.WriteLine($"[PLMBridge] SearchDesigns: GET {revUrl}");

                var revResp = _http.GetAsync(revUrl).GetAwaiter().GetResult();

                if (!revResp.IsSuccessStatusCode)
                    throw new Exception($"GET revisions: HTTP {(int)revResp.StatusCode}");

                var revJson  = revResp.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                var revToken = JToken.Parse(revJson);

                // API may return a plain array OR a Spring Page {content:[...]}
                var revisions = revToken is JArray direct
                    ? direct
                    : (revToken["content"] ?? revToken["revisions"] ?? revToken["data"])
                        as JArray
                      ?? new JArray();

                // ---- 3. Auf Tabellenformat mappen ----------------------------
                var designName  = Str(design, "name", "description") ?? designId;
                var designIdVal = Str(design, "id", "designId") ?? designId;

                var rows = new JArray();
                foreach (var rev in revisions)
                {
                    rows.Add(new JObject
                    {
                        ["id"]          = designIdVal,
                        ["description"] = designName,
                        ["revision"]    = Str(rev, "revision", "revisionId", "version", "id") ?? "",
                        ["material"]    = Str(rev, "material", "materialName", "materialDescription") ?? "",
                        ["status"]      = Str(rev, "status", "state", "workflowState") ?? "",
                        ["filePath"]    = Str(rev, "filePath", "cadFilePath") ?? ""
                    });
                }

                Console.WriteLine($"[PLMBridge] SearchDesigns: {rows.Count} Revision(en) gefunden.");
                return rows.ToString(Formatting.None);
            }
            catch (Exception ex)
            {
                // Unwind inner exceptions for clearer diagnostics
                var msg = ex.Message;
                if (ex.InnerException != null) msg += " → " + ex.InnerException.Message;
                if (ex.InnerException?.InnerException != null) msg += " → " + ex.InnerException.InnerException.Message;

                Console.WriteLine($"[PLMBridge] SearchDesigns ERROR: {msg}");
                return JsonConvert.SerializeObject(new { error = msg });
            }
        }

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
            try
            {
                var cacheDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    "PEB", "NX", "Cache");

                if (!Directory.Exists(cacheDir))
                    return "Cache directory does not exist.";

                var files = Directory.GetFiles(cacheDir);
                foreach (var f in files)
                    File.Delete(f);

                Console.WriteLine($"[PLMBridge] ClearCache: deleted {files.Length} file(s) from {cacheDir}");
                return $"Deleted {files.Length} file(s) from cache.";
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[PLMBridge] ClearCache ERROR: {ex.Message}");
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
        /// <returns>Absolute path of the newly saved file.</returns>
        public string SavePartAsDsId(string dsId)
        {
            try
            {
                // Validate format – prevents path traversal
                if (string.IsNullOrWhiteSpace(dsId) ||
                    !System.Text.RegularExpressions.Regex.IsMatch(dsId, @"^DS\d+$"))
                    throw new ArgumentException($"Invalid design ID: '{dsId}'", nameof(dsId));

                if (_nxSession == null)
                    throw new InvalidOperationException("No NX session available.");

                var displayPart = _nxSession.Parts.Display;
                if (displayPart == null)
                    throw new InvalidOperationException("No part is currently displayed in NX.");

                var cacheDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    "PEB", "NX", "Cache");
                Directory.CreateDirectory(cacheDir);

                var newPath = Path.Combine(cacheDir, dsId + ".prt");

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
                        Version      = GetNXAttribute(workPart, "VERSION",       "A"),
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
                        Version      = "B",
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
                Console.WriteLine($"  Version     : {attributes.Version}");
                Console.WriteLine($"  Material    : {attributes.Material}");

                if (_nxSession?.Parts.Work != null)
                {
                    var workPart = _nxSession.Parts.Work;
                    SetNXAttribute(workPart, "PARTNUMBER",  attributes.PartNumber);
                    SetNXAttribute(workPart, "DESCRIPTION", attributes.Description);
                    SetNXAttribute(workPart, "VERSION",     attributes.Version);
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

        [JsonProperty("version")]
        public string Version { get; set; } = string.Empty;

        [JsonProperty("material")]
        public string Material { get; set; } = string.Empty;

        [JsonProperty("lastModified")]
        public string LastModified { get; set; } = string.Empty;
    }
}
