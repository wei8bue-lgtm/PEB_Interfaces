# NXPLMInterface – PoC Setup & Entwicklungshandbuch

## Übersicht

Dieser Proof of Concept demonstriert eine **hybride CAD-PLM-Schnittstelle** für Siemens NX, bei der ein modernes Web-Frontend (HTML5 / Tailwind CSS) über ein eingebettetes **Microsoft WebView2**-Steuerelement in NX läuft. Die bidirektionale Kommunikation zwischen JavaScript und C# erfolgt über die **WebView2 Host-Object-Bridge**.

```
┌─────────────────────────────────────────────────────┐
│  Siemens NX (64-bit, .NET Framework 4.8)            │
│  ┌───────────────────────────────────────────────┐  │
│  │  NXBrowserForm (WinForms)                     │  │
│  │  ┌─────────────────────────────────────────┐  │  │
│  │  │  WebView2 (Chromium)                    │  │  │
│  │  │  ┌───────────────────────────────────┐  │  │  │
│  │  │  │  index.html + app.js              │  │  │  │
│  │  │  │  (Tailwind CSS, Vanilla JS)       │  │  │  │
│  │  │  └──────────┬────────────────────────┘  │  │  │
│  │  └─────────────┼───────────────────────────┘  │  │
│  │                │  chrome.webview.hostObjects   │  │
│  │  ┌─────────────▼───────────────────────────┐  │  │
│  │  │  PLMBridge.cs  (COM-visible)             │  │  │
│  │  │  · OpenCADFileInNX()                     │  │  │
│  │  │  · GetCADAttributes()                    │  │  │
│  │  │  · SetCADAttributes()                    │  │  │
│  │  └──────────────────────────────────────────┘  │  │
│  └───────────────────────────────────────────────┘  │
│              ↕  NX Open Managed API                  │
│  NXOpen.dll / NXOpen.UF.dll / NXOpen.Utilities.dll  │
└─────────────────────────────────────────────────────┘
```

---

## Projektstruktur

```
NXPLMInterface/
├── NXPLMInterface.csproj      # Projektdatei (.NET Framework 4.8 / net8.0-windows)
├── PLMBridge.cs               # COM-Bridge: JS ↔ C# ↔ NX Open
├── NXEmbeddedBrowser.cs       # WinForms UserControl + NXBrowserForm
├── NXStartup.cs               # NX Open Einsprungspunkte (Startup / GetUnloadOption)
└── wwwroot/
    ├── index.html             # Frontend-UI (Tailwind CSS via CDN)
    └── app.js                 # Frontend-Logik (Vanilla JS, kein Build-Schritt)
```

---

## Voraussetzungen

### NuGet-Pakete

| Paket | Version | Zweck |
|---|---|---|
| `Microsoft.Web.WebView2` | ≥ 1.0.4078 | Chromium-Browser-Steuerelement für WinForms |
| `Newtonsoft.Json` | ≥ 13.0.3 | JSON-Serialisierung der CAD-Attribute |

### NX Open Assemblies (lokale Referenzen)

Diese werden **nicht** über NuGet verteilt, sondern direkt aus der NX-Installation referenziert.  
Pfad: `%UGII_BASE_DIR%\NXBIN\managed\`

| Assembly | Inhalt |
|---|---|
| `NXOpen.dll` | Hauptklassen (Session, Part, …) |
| `NXOpen.UF.dll` | NX Open User Function Wrapper |
| `NXOpen.Utilities.dll` | Hilfsmethoden |

### WebView2 Runtime

Die **WebView2 Evergreen Runtime** muss auf dem Zielrechner installiert sein.  
Download: <https://developer.microsoft.com/microsoft-edge/webview2/>  
→ Im Unternehmensumfeld als MSI via SCCM/Intune verteilbar.

---

## Build & Deployment

### 1. Target Framework wählen

Öffne `NXPLMInterface.csproj` und passe `<TargetFramework>` an:

| NX-Version | Framework |
|---|---|
| NX 1953 – NX 2306 | `net48` |
| NX 2312+ | `net8.0-windows` |

### 2. NX Open Pfad setzen

Stelle sicher, dass die Umgebungsvariable `%UGII_BASE_DIR%` gesetzt ist  
(wird automatisch von der NX-Installation gesetzt, z. B. `C:\Program Files\Siemens\NX2312`).

### 3. Bauen

```powershell
cd NXPLMInterface
dotnet restore
dotnet build -c Release -p:Platform=x64
```

### 4. NX Deployment

Kopiere den gesamten `bin\Release\net48\` Ordner in dein NX-Startup-Verzeichnis,  
das in `%UGII_CUSTOM_DIRECTORY_FILE%` (udlist.dat) eingetragen ist.

**Mindest-Dateiliste im Deployment-Ordner:**
```
NXPLMInterface.dll
Microsoft.Web.WebView2.WinForms.dll
Microsoft.Web.WebView2.Core.dll
WebView2Loader.dll              ← aus dem NuGet-Paket
Newtonsoft.Json.dll
wwwroot\
  index.html
  app.js
```

### 5. Standalone-Test (ohne NX)

Für schnelle UI-Tests ohne NX-Installation:
1. Ändere in `NXPLMInterface.csproj`: `<OutputType>WinExe</OutputType>`
2. Füge einen `Main`-Einstiegspunkt hinzu der `StandaloneEntry.Run()` aufruft.
3. `dotnet run` startet das WinForms-Fenster ohne NX-Session (Demo-Modus).

---

## Erweiterung auf weitere CAD-Systeme

Das `IPLMBridge`-Interface ermöglicht es, weitere Implementierungen zu erstellen:

```
IPLMBridge
├── PLMBridge          (Siemens NX)       ← jetzt implementiert
├── InventorBridge     (Autodesk Inventor) ← nächster Schritt
├── SolidEdgeBridge    (Siemens SE)
└── SolidWorksBridge   (Dassault SW)
```

Jede Bridge-Klasse wird als eigenes Add-In kompiliert und unter demselben  
`"plmBridge"`-Namen im WebView2 registriert, sodass das JavaScript-Frontend  
**keinen Code ändern** muss.

---

## Sicherheitshinweise

- Navigationen werden in `NXEmbeddedBrowser.cs` auf `file://` und `localhost` beschränkt.
- Die `PLMBridge`-Methoden validieren alle Eingaben (null/empty checks).
- JSON-Deserialisierung erfolgt mit `Newtonsoft.Json` (keine `eval`-Verwendung im JS).
- `jsonAttributes` wird vor der Verarbeitung deserialisiert – kein direktes String-Forwarding an NX.

---

## Lizenz

Proof of Concept – intern. Nicht für Produktionseinsatz ohne vollständige Code-Review freigegeben.
