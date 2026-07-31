/**
 * app.js – PLM Interface Frontend Logic
 *
 * Communication pattern (WebView2 host objects):
 *   const bridge = chrome.webview.hostObjects.plmBridge;
 *   await bridge.MethodName(arg1, arg2);
 *
 * All bridge calls are async (return Promises) because WebView2 marshals
 * them asynchronously across the process boundary.
 *
 * Architecture note:
 *   This file is intentionally self-contained (no build step, no bundler)
 *   so it works directly as a file:// resource inside WebView2.
 *   In a production setup, replace with a proper framework (React/Vue/Svelte)
 *   and serve from localhost via ASP.NET Core Kestrel.
 */

'use strict';

// ---------------------------------------------------------------------------
// PEB Datenbank API
// ---------------------------------------------------------------------------

const API_BASE = 'https://rngvm01429.de.bosch.com:8444';

// Demo-Daten – nur als Fallback wenn API nicht erreichbar
const DEMO_PARTS = [
  {
    id:          'PRT-00042',
    description: 'Gehäusedeckel Pumpeneinheit',
    revision:    'B',
    material:    'AlSi10Mg',
    status:      'Freigegeben',
    filePath:    'C:\\PLM_Cache\\PRT-00042_B.prt'
  },
  {
    id:          'PRT-00117',
    description: 'Antriebswelle Hauptgetriebe',
    revision:    'C',
    material:    '42CrMo4',
    status:      'In Arbeit',
    filePath:    'C:\\PLM_Cache\\PRT-00117_C.prt'
  },
  {
    id:          'ASM-00008',
    description: 'Baugruppe Lüfterrad komplett',
    revision:    'A',
    material:    'PA66-GF30',
    status:      'Freigegeben',
    filePath:    'C:\\PLM_Cache\\ASM-00008_A.prt'
  },
  {
    id:          'PRT-00203',
    description: 'Lagerdeckel hinten',
    revision:    'A',
    material:    'GJL-250',
    status:      'Gesperrt',
    filePath:    'C:\\PLM_Cache\\PRT-00203_A.prt'
  },
  {
    id:          'PRT-00089',
    description: 'Distanzscheibe Wälzlager',
    revision:    'D',
    material:    '100Cr6',
    status:      'Freigegeben',
    filePath:    'C:\\PLM_Cache\\PRT-00089_D.prt'
  }
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Returns the WebView2 host-object proxy, or null when running outside WebView2
 * (e.g. during standalone browser testing).
 */
function getBridge() {
  try {
    return window.chrome?.webview?.hostObjects?.plmBridge ?? null;
  } catch {
    return null;
  }
}

/** Appends a timestamped line to the activity log panel. */
function log(message, level = 'info') {
  const logEl = document.getElementById('activity-log');
  if (!logEl) return;

  const colors = {
    info:    'text-green-400',
    warn:    'text-yellow-300',
    error:   'text-red-400',
    success: 'text-cyan-300'
  };

  const time = new Date().toLocaleTimeString('de-DE');
  const div  = document.createElement('div');
  div.className = colors[level] ?? colors.info;
  div.textContent = `[${time}] ${message}`;

  logEl.appendChild(div);
  logEl.scrollTop = logEl.scrollHeight;
}

/** Shows a brief inline banner then hides it after a delay. */
function showBanner(id, durationMs = 3000) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('hidden');
  el.classList.add('flex');
  setTimeout(() => {
    el.classList.add('hidden');
    el.classList.remove('flex');
  }, durationMs);
}

/** Shows a brief toast notification (alert() is disabled in WebView2). */
function showToast(message, type = 'warn', durationMs = 5000) {
  const toast = document.getElementById('toast');
  const inner = document.getElementById('toast-inner');
  const msg   = document.getElementById('toast-msg');
  if (!toast || !inner || !msg) return;

  const styles = {
    warn:    'bg-amber-50 border-amber-300 text-amber-800',
    error:   'bg-red-50   border-red-300   text-red-700',
    success: 'bg-green-50 border-green-300 text-green-700',
    info:    'bg-blue-50  border-blue-300  text-blue-700',
  };
  inner.className =
    `rounded-xl shadow-lg border px-4 py-3 text-sm font-medium flex items-center gap-3 ${styles[type] ?? styles.info}`;
  msg.textContent = message;
  toast.classList.remove('hidden');
  clearTimeout(toast._tid);
  toast._tid = setTimeout(() => toast.classList.add('hidden'), durationMs);
}

/**
 * Shows the cache-or-PEB modal and returns a Promise that resolves to
 * 'cache' (open local copy) or 'peb' (re-download from server).
 */
function askCacheOrPEB(fileName) {
  return new Promise((resolve) => {
    const modal  = document.getElementById('cache-modal');
    const msgEl  = document.getElementById('cache-modal-msg');
    const btnPeb = document.getElementById('cache-modal-peb');
    const btnCac = document.getElementById('cache-modal-cache');
    if (!modal) { resolve('peb'); return; }

    msgEl.textContent =
      `"${fileName}" is already in the local cache. Which version would you like to open?`;
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    const done = (choice) => {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      btnPeb.onclick = null;
      btnCac.onclick = null;
      resolve(choice);
    };
    btnPeb.onclick = () => done('peb');
    btnCac.onclick = () => done('cache');
  });
}

/** Returns the status badge HTML for a given status string. */
function statusBadge(status) {
  const map = {
    'Freigegeben': 'bg-green-100 text-green-700',
    'In Arbeit':   'bg-yellow-100 text-yellow-700',
    'Gesperrt':    'bg-red-100 text-red-700'
  };
  const cls = map[status] ?? 'bg-slate-100 text-slate-600';
  return `<span class="inline-block rounded-full px-2 py-0.5 text-xs font-medium ${cls}">${status}</span>`;
}

// ---------------------------------------------------------------------------
// App namespace – all public functions called from HTML
// ---------------------------------------------------------------------------

const App = (() => {

  // ---- Internal state ------------------------------------------------------

  let _allParts       = [...DEMO_PARTS];
  let _currentAttrs   = null;   // last loaded CadAttributes object
  let _bridgeReady    = false;

  // ---- Bridge connectivity -------------------------------------------------

  async function _checkBridge() {
    const bridge = getBridge();
    const statusEl = document.getElementById('bridge-status');

    if (bridge) {
      try {
        // A lightweight ping: call GetCADAttributes to verify the bridge responds
        await bridge.GetCADAttributes();
        _bridgeReady = true;
        if (statusEl) {
          statusEl.innerHTML =
            '<span class="w-2 h-2 rounded-full bg-green-400"></span> NX connected';
        }
        log('Bridge connected – NX Add-In responding.', 'success');
      } catch (err) {
        _bridgeReady = false;
        if (statusEl) {
          statusEl.innerHTML =
            '<span class="w-2 h-2 rounded-full bg-red-400"></span> Bridge error';
        }
        log(`Bridge error: ${err}`, 'error');
      }
    } else {
      _bridgeReady = false;
      if (statusEl) {
        statusEl.innerHTML =
          '<span class="w-2 h-2 rounded-full bg-orange-400"></span> Standalone (Demo)';
      }
      log('WebView2 bridge not available – running in demo mode.', 'warn');
    }
  }

  // ---- Table rendering -----------------------------------------------------

  /**
   * Special sentinel: null = initial state (no search yet),
   *                   []   = search returned no results.
   */
  function _renderTable(parts) {
    const tbody    = document.getElementById('parts-table-body');
    const countEl  = document.getElementById('row-count');
    if (!tbody) return;

    if (parts === null) {
      // Initial / cleared state
      tbody.innerHTML =
        `<tr><td colspan="6"
               class="px-4 py-10 text-center text-sm text-slate-400">
           Enter a Design ID and start the search.
         </td></tr>`;
      if (countEl) countEl.textContent = '';
      return;
    }

    if (parts.length === 0) {
      tbody.innerHTML =
        `<tr><td colspan="6"
               class="px-4 py-8 text-center text-sm text-slate-400">
           No design found.
         </td></tr>`;
      if (countEl) countEl.textContent = '0 results';
      return;
    }

    tbody.innerHTML = parts.map(part => `
      <tr class="hover:bg-brand-light/40 cursor-default" data-id="${part.id}">
        <td class="px-4 py-3 font-mono text-sm font-semibold text-slate-700">
          ${part.id}
        </td>
        <td class="px-4 py-3 text-sm text-slate-700">${part.description}</td>
        <td class="px-4 py-3 text-sm text-slate-500">${part.revision}</td>
        <td class="px-4 py-3 text-sm text-slate-500">${part.material}</td>
        <td class="px-4 py-3">${statusBadge(part.status)}</td>
        <td class="px-4 py-3 text-center">
          <button
            onclick="App.openInNX('${part.id}', '${part.revisionApiId}')"
            class="rounded-lg bg-brand hover:bg-brand-dark text-white
                   px-3 py-1.5 text-xs font-medium transition shadow-sm
                   disabled:opacity-50 disabled:cursor-not-allowed">
            Open in NX
          </button>
        </td>
      </tr>
    `).join('');

    if (countEl) countEl.textContent = `${parts.length} result${parts.length !== 1 ? 's' : ''}`;
  }

  // ---- PEB API search -------------------------------------------------------

  /**
   * Searches the PEB database via direct fetch() (credentials: 'include').
   * WebView2 handles Basic-Auth automatically (shows credential dialog on first request,
   * then reuses the JSESSIONID session cookie).
   * CORS is bypassed via --disable-web-security in the WebView2 browser args.
   */
  async function _searchFromApi(designId) {
    const opts = {
      credentials: 'include',
      headers: { 'Accept': 'application/json' }
    };

    // -- Wildcard search: use list/search endpoint + client-side filter -------
    if (designId.includes('*')) {
      // Build a regex from the wildcard pattern so results are filtered precisely
      // e.g. "DS0000001*" → /^DS0000001.*$/i  (does NOT match "DS00000001")
      const wildcardRegex = new RegExp(
        '^' + designId.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');

      let designs;
      try {
        const resp = await fetch(
          `${API_BASE}/api/v1/designs?search=${encodeURIComponent(designId)}&limit=50`, opts);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        const raw = Array.isArray(data)
          ? data
          : (data.content ?? data.designs ?? data.data ?? []);
        // Apply client-side filter to enforce exact wildcard semantics
        designs = raw.filter(d => wildcardRegex.test(d.id ?? d.designId ?? ''));
      } catch (err) {
        log(`Wildcard search error: ${err.message}`, 'error');
        _renderTable([]);
        return;
      }
      if (designs.length === 0) {
        _renderTable([]);
        log(`No designs matched pattern "${designId}".`, 'warn');
        return;
      }

      // Fetch revisions for every matched design in parallel
      const allRows = [];
      await Promise.all(designs.map(async d => {
        const dId   = d.id ?? d.designId ?? '';
        const dName = d.name ?? d.description ?? dId;
        let revisions = [];
        try {
          const rResp = await fetch(
            `${API_BASE}/api/v1/designs/${encodeURIComponent(dId)}/revisions`, opts);
          if (rResp.ok) {
            const rData = await rResp.json();
            revisions = Array.isArray(rData)
              ? rData
              : (rData.content ?? rData.revisions ?? rData.data ?? []);
          }
        } catch { /* skip – show design row without revision */ }

        if (revisions.length > 0) {
          revisions.forEach(rev => {
            allRows.push({
              id:            dId,
              description:   dName,
              revision:      String(rev.revision ?? rev.revisionId ?? rev.version ?? rev.id ?? ''),
              revisionApiId: String(rev.id ?? rev.revisionId ?? rev.revision ?? ''),
              material:      rev.material ?? rev.materialName ?? rev.materialDescription ?? '',
              status:        rev.status ?? rev.state ?? rev.workflowState ?? '',
            });
          });
        } else {
          allRows.push({
            id:            dId,
            description:   dName,
            revision:      String(d.revision ?? d.currentRevision ?? ''),
            revisionApiId: '',
            material:      d.material ?? '',
            status:        d.status ?? d.state ?? '',
          });
        }
      }));

      _renderTable(allRows);
      log(`${allRows.length} revision(s) across ${designs.length} design(s) for "${designId}".`, 'success');
      return;
    }

    // -- Exact lookup -------------------------------------------------------
    let design;
    try {
      const resp = await fetch(
        `${API_BASE}/api/v1/designs/${encodeURIComponent(designId)}`, opts);

      if (resp.status === 404) {
        _renderTable([]);
        log(`No design found for "${designId}".`, 'warn');
        return;
      }
      if (!resp.ok) throw new Error(`GET designs: HTTP ${resp.status}`);

      design = await resp.json();
    } catch (err) {
      log(`API error (design): ${err.message}`, 'error');
      _renderTable([]);
      return;
    }

    const designName = design.name ?? design.description ?? designId;

    // -- 2. Revisions loaded -----------------------------------------------
    let revisions;
    try {
      const resp = await fetch(
        `${API_BASE}/api/v1/designs/${encodeURIComponent(designId)}/revisions`, opts);

      if (!resp.ok) throw new Error(`GET revisions: HTTP ${resp.status}`);

      const data = await resp.json();
      revisions = Array.isArray(data)
        ? data
        : (data.content ?? data.revisions ?? data.data ?? []);
    } catch (err) {
      log(`API error (revisions): ${err.message}`, 'error');
      _renderTable([]);
      return;
    }

    if (revisions.length === 0) {
      _renderTable([]);
      log(`Design "${designId}" has no revisions.`, 'warn');
      return;
    }

    // -- 3. Map to table format -------------------------------------------
    const rows = revisions.map(rev => ({
      id:            design.id ?? design.designId ?? designId,
      description:   designName,
      revision:      String(rev.revision ?? rev.revisionId ?? rev.version ?? rev.id ?? ''),
      revisionApiId: String(rev.id ?? rev.revisionId ?? rev.revision ?? ''),
      material:      rev.material ?? rev.materialName ?? rev.materialDescription ?? '',
      status:        rev.status ?? rev.state ?? rev.workflowState ?? '',
    }));

    _renderTable(rows);
    log(`${rows.length} revision(s) for "${designId}" loaded.`, 'success');
  }

  // ---- Assembly helpers ---------------------------------------------------

  /**
   * Downloads a single component's .prt to cache (skips if already cached).
   * Returns the local path, or null if no .prt dataset found / download failed.
   */
  async function _downloadPrtToCache(bridge, designId, revisionId) {
    const opts = { credentials: 'include', headers: { 'Accept': 'application/json' } };

    // Get datasets  (API: GET /api/v1/datasets?revisionId=<num>&revisionType=DESIGN)
    let prtDataset = null;
    try {
      const dsUrl = `${API_BASE}/api/v1/datasets?revisionId=${encodeURIComponent(revisionId)}&revisionType=DESIGN`;
      const resp = await fetch(dsUrl, opts);
      if (resp.ok) {
        const data = await resp.json();
        const datasets = Array.isArray(data)
          ? data : (data.content ?? data.datasets ?? data.data ?? []);
        const prtList = datasets.filter(d =>
          (d.fileName ?? d.name ?? '').toLowerCase().endsWith('.prt'));
        // Always use the most recently uploaded dataset
        prtList.sort((a, b) => {
          const ta = new Date(a.createdAt ?? a.created ?? a.uploadDate ?? 0).getTime();
          const tb = new Date(b.createdAt ?? b.created ?? b.uploadDate ?? 0).getTime();
          return tb - ta; // descending → newest first
        });
        prtDataset = prtList[0] ?? null;
      } else {
        const txt = await resp.text().catch(() => '');
        log(`Dataset error for "${designId}" rev ${revisionId}: HTTP ${resp.status} ${txt.slice(0, 100)}`, 'warn');
      }
    } catch (err) {
      log(`Dataset error for "${designId}": ${err.message}`, 'warn');
      return null;
    }
    if (!prtDataset) return null;

    const fileName = prtDataset.fileName ?? prtDataset.name ?? `${designId}.prt`;

    // Cache hit?
    try {
      const cached = (await bridge.GetCachedPath(fileName)) ?? '';
      if (cached) { log(`Cache hit: ${fileName}`); return cached; }
    } catch { /* treat as not cached */ }

    // Download
    const dsId = prtDataset.datasetId ?? prtDataset.id ?? '';
    const rawUrl = prtDataset.downloadUrl ?? prtDataset.contentUrl ?? prtDataset.url ??
      (dsId ? `/api/v1/datasets/${dsId}/download` : null);
    if (!rawUrl) { log(`No download URL for "${fileName}"`, 'warn'); return null; }
    const downloadUrl = rawUrl.startsWith('/') ? `${API_BASE}${rawUrl}` : rawUrl;

    log(`Downloading child: ${fileName} \u2026`);
    try {
      const dlResp = await fetch(downloadUrl, { credentials: 'include' });
      if (!dlResp.ok) throw new Error(`HTTP ${dlResp.status}`);
      const blob = await dlResp.blob();
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('FileReader failed'));
        reader.readAsDataURL(blob);
      });
      const localPath = await bridge.SaveToCache(base64, fileName);
      log(`Cached child: ${fileName}`);
      return localPath;
    } catch (err) {
      log(`Failed to cache "${fileName}": ${err.message}`, 'warn');
      return null;
    }
  }

  /**
   * Recursively walks the assembly tree and downloads every child .prt to cache.
   * Uses a visited-set to handle circular references; depth-limited to 10 levels.
   */
  async function _downloadAssemblyTree(bridge, designId, revisionId,
                                        visited = new Set(), depth = 0) {
    if (depth > 10) return;
    const key = `${designId}@${revisionId}`;
    if (visited.has(key)) return;
    visited.add(key);

    const opts = { credentials: 'include', headers: { 'Accept': 'application/json' } };
    let children = [];
    try {
      // API: GET /api/v1/designs/{designId}/structure/children
      const resp = await fetch(
        `${API_BASE}/api/v1/designs/${encodeURIComponent(designId)}/structure/children`,
        opts);
      if (resp.ok) {
        const data = await resp.json();
        children = Array.isArray(data)
          ? data : (data.content ?? data.children ?? data.data ?? []);
      } else {
        log(`Structure endpoint HTTP ${resp.status} for "${designId}"`, 'warn');
      }
    } catch (err) {
      log(`Structure fetch error for "${designId}": ${err.message}`, 'warn');
    }

    if (children.length === 0) return;

    log(`Assembly [L${depth + 1}]: ${children.length} child(ren) under "${designId}"`);

    // Response fields: designId, revisionId (numeric), isLeaf, childCount
    // Filter: keep only entries that have a designId (no separate type field in this API)
    const designChildren = children.filter(c => !!(c.designId ?? c.id ?? c.childId ?? ''));

    for (const child of designChildren) {
      const cDesignId = child.designId ?? child.id ?? child.childId ?? '';
      if (!cDesignId) continue;

      let cRevId = child.revisionId ?? child.childRevisionId ?? child.revision ?? '';

      // Fallback: if the structure endpoint doesn't include revisionId,
      // fetch the latest revision for this design explicitly
      if (cRevId === '' || cRevId == null) {
        try {
          const revResp = await fetch(
            `${API_BASE}/api/v1/designs/${encodeURIComponent(cDesignId)}/revisions`,
            opts);
          if (revResp.ok) {
            const revData = await revResp.json();
            const revList = Array.isArray(revData)
              ? revData : (revData.content ?? revData.revisions ?? []);
            if (revList.length > 0) {
              cRevId = revList[0].id ?? revList[0].revisionId ?? '';
              log(`Resolved revision for child "${cDesignId}": ${cRevId}`);
            }
          }
        } catch (err) {
          log(`Could not resolve revision for child "${cDesignId}": ${err.message}`, 'warn');
        }
      }

      if (cRevId === '' || cRevId == null) {
        log(`Skipping child "${cDesignId}" – no revision found`, 'warn');
        continue;
      }

      // Guard BEFORE _downloadPrtToCache to avoid redundant cache/network calls
      const childKey = `${cDesignId}@${cRevId}`;
      if (visited.has(childKey)) continue;
      await _downloadPrtToCache(bridge, cDesignId, String(cRevId));
      // Skip recursion if API already tells us this node has no children
      if (child.isLeaf === true || child.childCount === 0) continue;
      await _downloadAssemblyTree(bridge, cDesignId, String(cRevId), visited, depth + 1);
    }
  }

  // ---- Public API ----------------------------------------------------------

  /**
   * Opens a CAD file in NX via the PLMBridge host object.
   */
  async function openInNX(designId, revisionApiId) {
    const opts = { credentials: 'include', headers: { 'Accept': 'application/json' } };
    let prtDataset = null;

    log(`Checking datasets for "${designId}" / revision "${revisionApiId}"\u2026`);

    // -- 1. Fetch datasets and find .prt ------------------------------------
    if (revisionApiId) {
      try {
        const resp = await fetch(
          `${API_BASE}/api/v1/designs/${encodeURIComponent(designId)}/revisions/${encodeURIComponent(revisionApiId)}/datasets`,
          opts);
        if (resp.ok) {
          const data = await resp.json();
          const datasets = Array.isArray(data)
            ? data
            : (data.content ?? data.datasets ?? data.data ?? []);
          const prtList = datasets.filter(d => {
            const name = (d.fileName ?? d.name ?? d.file ?? d.originalFileName ?? '').toLowerCase();
            return name.endsWith('.prt');
          });
          // Always use the most recently uploaded dataset
          prtList.sort((a, b) => {
            const ta = new Date(a.createdAt ?? a.created ?? a.uploadDate ?? 0).getTime();
            const tb = new Date(b.createdAt ?? b.created ?? b.uploadDate ?? 0).getTime();
            return tb - ta; // descending → newest first
          });
          prtDataset = prtList[0] ?? null;
        }
      } catch (err) {
        log(`Dataset lookup error: ${err.message}`, 'error');
      }
    }

    if (!prtDataset) {
      const msg = `No .prt dataset found for "${designId}" revision "${revisionApiId}".`;
      log(msg, 'warn');
      showToast(msg, 'warn');
      return;
    }

    // -- 2. Build download URL and filename --------------------------------
    const fileName  = prtDataset.fileName ?? prtDataset.name ?? `${designId}.prt`;
    const datasetId = prtDataset.id ?? prtDataset.datasetId ?? '';
    const rawUrl =
      prtDataset.downloadUrl ?? prtDataset.contentUrl ?? prtDataset.url ??
      `/api/v1/designs/${encodeURIComponent(designId)}/revisions/${encodeURIComponent(revisionApiId)}/datasets/${encodeURIComponent(datasetId)}/content`;
    const downloadUrl = rawUrl.startsWith('/') ? `${API_BASE}${rawUrl}` : rawUrl;

    const bridge = getBridge();
    if (!bridge) {
      log('Demo mode: bridge not available.', 'warn');
      return;
    }

    // -- 3. Check local cache ----------------------------------------------
    let localPath = '';
    try { localPath = (await bridge.GetCachedPath(fileName)) ?? ''; } catch { /* not cached */ }

    if (localPath) {
      const choice = await askCacheOrPEB(fileName);
      if (choice === 'cache') {
        log(`Opening cached version: ${localPath}`);
        // Still sync children even when main file comes from cache
        log(`Checking assembly structure for "${designId}"\u2026`);
        await _downloadAssemblyTree(bridge, designId, revisionApiId);
        try {
          await bridge.OpenCADFileInNX(designId, localPath);
          log(`NX: "${fileName}" opened from cache.`, 'success');
          showToast(`"${fileName}" opened in NX (cached).`, 'success');
        } catch (err) {
          log(`Error opening in NX: ${err}`, 'error');
        }
        return;
      }
      // User chose PEB \u2192 re-download and overwrite
      log(`Overwriting cached "${fileName}" with version from PEB\u2026`, 'warn');
      showToast(`Overwriting cached "${fileName}" with PEB version\u2026`, 'info');
    }

    // -- 4. Download via fetch() (reuses WebView2 SSO session) -------------
    log(`Downloading "${fileName}" \u2026`);
    let base64;
    try {
      const dlResp = await fetch(downloadUrl, { credentials: 'include' });
      if (!dlResp.ok) throw new Error(`HTTP ${dlResp.status}`);
      const blob = await dlResp.blob();
      base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('FileReader failed'));
        reader.readAsDataURL(blob);
      });
    } catch (err) {
      log(`Download error: ${err.message}`, 'error');
      showToast(`Download failed: ${err.message}`, 'error');
      return;
    }

    // -- 5. Save to cache (overwrites if present) --------------------------
    try {
      localPath = await bridge.SaveToCache(base64, fileName);
      log(`Cached: ${localPath}`);
    } catch (err) {
      log(`Cache write error: ${err}`, 'error');
      showToast(`Failed to save to cache: ${err}`, 'error');
      return;
    }

    // -- 6. Download assembly children (recursive, cache-first) ------------
    log(`Checking assembly structure for "${designId}"\u2026`);
    await _downloadAssemblyTree(bridge, designId, revisionApiId);

    // -- 7. Open in NX -----------------------------------------------------
    try {
      await bridge.OpenCADFileInNX(designId, localPath);
      log(`NX: "${fileName}" opened successfully.`, 'success');
      showToast(`"${fileName}" opened in NX.`, 'success');
    } catch (err) {
      log(`Error opening in NX: ${err}`, 'error');
    }
  }

  /**
   * Loads the current CAD attributes from NX and populates the editor form.
   */
  async function loadAttributes() {
    log('Loading attributes from NX…');

    const bridge = getBridge();
    let json;

    if (bridge) {
      try {
        json = await bridge.GetCADAttributes();
        log('Attributes loaded from NX.', 'success');
      } catch (err) {
        log(`Error loading attributes: ${err}`, 'error');
        return;
      }
    } else {
      // Demo fallback – mirror DEMO_PARTS[0]
      json = JSON.stringify({
        partNumber:   'PRT-00042',
        description:  'Gehäusedeckel Pumpeneinheit',
        revision:     'B',
        material:     'AlSi10Mg',
        lastModified: '2026-07-08T00:00:00Z'
      });
      log('Demo mode: dummy attributes loaded.', 'warn');
    }

    try {
      _currentAttrs = JSON.parse(json);
      _populateForm(_currentAttrs);
    } catch (err) {
      log(`JSON parse error: ${err}`, 'error');
    }
  }

  function _populateForm(attrs) {
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val ?? '';
    };
    set('attr-partNumber',   attrs.partNumber);
    set('attr-description',  attrs.description);
    set('attr-revision',     attrs.revision);
    set('attr-material',     attrs.material);
    set('attr-lastModified', attrs.lastModified);
  }

  /**
   * Resets the form to the last loaded values.
   */
  function resetAttributes() {
    if (_currentAttrs) {
      _populateForm(_currentAttrs);
      log('Form reset.');
    }
  }

  /**
   * Collects the form values and sends them to NX via SetCADAttributes().
   */
  async function saveAttributes() {
    const get = id => document.getElementById(id)?.value?.trim() ?? '';

    const attrs = {
      partNumber:   get('attr-partNumber'),
      description:  get('attr-description'),
      revision:     get('attr-revision'),
      material:     get('attr-material'),
      lastModified: new Date().toISOString()
    };

    const json = JSON.stringify(attrs);
    log(`Sending attributes: ${json}`);

    const bridge = getBridge();
    if (bridge) {
      try {
        await bridge.SetCADAttributes(json);
        log('Attributes saved to NX.', 'success');
        showBanner('save-banner');
        _currentAttrs = attrs;   // update local snapshot
      } catch (err) {
        log(`Error saving: ${err}`, 'error');
      }
    } else {
      log(`Demo mode: SetCADAttributes() not called. Payload: ${json}`, 'warn');
      showBanner('save-banner');
    }
  }

  /**
   * Searches the PEB database by Design ID.
   * Falls back to local demo data when the API is unreachable.
   */
  async function filterTable() {
    const query = (document.getElementById('search-input')?.value ?? '').trim();

    if (!query) {
      _renderTable(null);
      return;
    }

    // Loading indicator
    const tbody = document.getElementById('parts-table-body');
    if (tbody) {
      tbody.innerHTML =
        `<tr><td colspan="6"
               class="px-4 py-8 text-center text-sm text-slate-400">
           <span class="animate-pulse">⧗ Searching…</span>
         </td></tr>`;
    }

    log(`Searching for "${query}"…`);
    await _searchFromApi(query);
  }

  /**
   * Clears the search input and resets the table to its initial state.
   */
  function clearSearch() {
    const el = document.getElementById('search-input');
    if (el) el.value = '';
    _renderTable(null);
    log('Search cleared.');
  }

  /**
   * Reads the currently active NX part, creates a new design in PEB,
   * and uploads the .prt renamed to the auto-assigned design ID.
   */
  async function saveToPEB() {
    const bridge = getBridge();
    if (!bridge) { log('Bridge not available \u2013 cannot save to PEB.', 'error'); return; }

    const opts = { credentials: 'include', headers: { Accept: 'application/json' } };

    // 1. Read active NX part from disk
    log('Reading active NX part from disk\u2026');
    showToast('Reading active NX part\u2026', 'info', 10000);
    let fileName, base64Data, sizeBytes;
    try {
      const raw  = await bridge.GetActivePrtAsBase64();
      const info = JSON.parse(raw);
      fileName   = info.fileName;
      base64Data = info.base64;
      sizeBytes  = info.sizeBytes ?? 0;
      log(`Read "${fileName}" (${(sizeBytes / 1024).toFixed(1)} KB)`);
    } catch (err) {
      log(`Cannot read active NX part: ${err}`, 'error');
      showToast(`Cannot read NX part: ${err}`, 'error');
      return;
    }

    // Detect whether the file is already associated with a PEB design
    // (filename matches DS00000001.prt → update mode, skip create steps)
    const existingDsMatch = fileName.match(/^(DS\d+)\.prt$/i);
    const isUpdate        = !!existingDsMatch;

    let newDesignId, revisionId, existingDatasets = [];

    if (isUpdate) {
      // ---- UPDATE MODE: file already carries a DS ID ----------------------
      newDesignId = existingDsMatch[1].toUpperCase();
      log(`Updating existing design "${newDesignId}" in PEB\u2026`);
      showToast(`Updating "${newDesignId}" in PEB\u2026`, 'info', 10000);
    } else {
      // ---- CREATE MODE: new file, assign a new DS number ------------------

      // 2. Find next free DS number
      log('Finding next free design number\u2026');
      try {
        const resp = await fetch(`${API_BASE}/api/v1/designs?search=DS*&limit=1000`, opts);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data    = await resp.json();
        const entries = Array.isArray(data) ? data : (data.content ?? data.designs ?? data.data ?? []);
        let maxNum = 0;
        for (const entry of entries) {
          const id = entry.id ?? entry.designId ?? '';
          const m  = id.match(/^DS(\d+)$/);
          if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
        }
        newDesignId = `DS${String(maxNum + 1).padStart(8, '0')}`;
        log(`Next design ID: ${newDesignId}`);
      } catch (err) {
        log(`Failed to determine next ID: ${err}`, 'error');
        showToast(`Cannot determine next design ID: ${err}`, 'error');
        return;
      }

      // 3. Create new design in PEB
      log(`Creating design "${newDesignId}" in PEB\u2026`);
      try {
        const resp = await fetch(`${API_BASE}/api/designs`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ name: newDesignId, department: 'NX', mass: '', material: '' })
        });
        if (!resp.ok) {
          const txt = await resp.text().catch(() => '');
          throw new Error(`HTTP ${resp.status}: ${txt.slice(0, 120)}`);
        }
        // Defensive parse: large/malformed responses are handled gracefully
        const txt = await resp.text();
        let created;
        try {
          created = JSON.parse(txt);
        } catch {
          const m = txt.match(/"id"\s*:\s*"(DS\d+)"/);
          if (m) created = { id: m[1] };
          else throw new Error(`Unexpected response (${txt.length} chars): ${txt.slice(0, 200)}`);
        }
        newDesignId = created.id ?? created.designId ?? created.objectId ?? newDesignId;
        log(`Design created: ${newDesignId}`);
      } catch (err) {
        log(`Failed to create design: ${err}`, 'error');
        showToast(`Create design failed: ${err}`, 'error');
        return;
      }
    }

    // 4. Get revision ID (shared for both create and update)
    log(`Fetching revision for "${newDesignId}"\u2026`);
    try {
      const resp = await fetch(
        `${API_BASE}/api/v1/designs/${encodeURIComponent(newDesignId)}/revisions`, opts);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data    = await resp.json();
      const revList = Array.isArray(data) ? data : (data.content ?? data.revisions ?? []);
      if (revList.length === 0) throw new Error('No revisions found');
      const rev = revList[0];
      revisionId = rev.revisionId ?? rev.id;
      if (revisionId == null) throw new Error('Cannot determine revision ID');
      // Datasets are embedded in the revision object – no extra API call needed
      existingDatasets = Array.isArray(rev.datasets) ? rev.datasets : [];
      log(`Revision ID: ${revisionId} (${existingDatasets.length} existing dataset(s))`);
    } catch (err) {
      log(`Failed to get revision: ${err}`, 'error');
      showToast(`Revision lookup failed: ${err}`, 'error');
      return;
    }

    // 4b. Rolling dataset limit: keep at most 3 DESIGN_NX datasets per revision.
    //     Datasets are already embedded in the revision object – no extra API call needed.
    const MAX_DATASETS = 3;
    try {
      const prtDs = existingDatasets.filter(d => {
        const cat  = (d.categoryKey ?? '').toUpperCase();
        const name = (d.fileName ?? '').toLowerCase();
        return cat === 'DESIGN_NX' || name.endsWith('.prt');
      });
      if (prtDs.length >= MAX_DATASETS) {
        // Sort ascending so oldest come first
        prtDs.sort((a, b) => {
          const ta = new Date(a.createdDate ?? a.createdAt ?? 0).getTime();
          const tb = new Date(b.createdDate ?? b.createdAt ?? 0).getTime();
          return ta - tb;
        });
        const toDelete = prtDs.slice(0, prtDs.length - (MAX_DATASETS - 1));
        for (const ds of toDelete) {
          const dsId = ds.datasetId ?? ds.id;
          if (!dsId) continue;
          const delResp = await fetch(
            `${API_BASE}/api/v1/datasets/${encodeURIComponent(dsId)}`,
            { method: 'DELETE', credentials: 'include' });
          if (delResp.ok) {
            log(`Removed oldest dataset "${ds.fileName ?? dsId}" (limit: ${MAX_DATASETS}).`);
          } else {
            log(`Could not delete dataset ${dsId}: HTTP ${delResp.status}`, 'warn');
          }
        }
      }
    } catch (err) {
      log(`Dataset cleanup warning: ${err}`, 'warn'); // non-fatal, continue with upload
    }

    // 5. Upload .prt
    const uploadName = `${newDesignId}.prt`;
    log(`Uploading "${uploadName}" (${(sizeBytes / 1024).toFixed(1)} KB)\u2026`);
    try {
      const binary = atob(base64Data);
      const bytes  = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'application/octet-stream' });

      const form = new FormData();
      form.append('revisionId',   String(revisionId));
      form.append('revisionType', 'DESIGN');
      form.append('category',     'DESIGN_NX');
      form.append('file', blob, uploadName);

      const uploadResp = await fetch(`${API_BASE}/api/v1/datasets/upload`, {
        method: 'POST',
        credentials: 'include',
        body: form
      });
      if (!uploadResp.ok) {
        const txt = await uploadResp.text().catch(() => '');
        throw new Error(`HTTP ${uploadResp.status}: ${txt.slice(0, 120)}`);
      }

      if (isUpdate) {
        log(`Updated design "${newDesignId}" in PEB.`, 'success');
        showToast(`Updated "${newDesignId}" in PEB`, 'success');
      } else {
        log(`Saved to PEB: design "${newDesignId}", file "${uploadName}".`, 'success');
        showToast(`Saved to PEB as "${newDesignId}"`, 'success');

        // 6. Rename part in NX to DS ID so future saves update the same design
        try {
          const newPath = await bridge.SavePartAsDsId(newDesignId);
          log(`NX part renamed \u2192 "${newPath}"`, 'success');
        } catch (renameErr) {
          log(`Upload succeeded, but NX rename failed: ${renameErr}`, 'warn');
        }
      }
    } catch (err) {
      log(`Upload failed: ${err}`, 'error');
      showToast(`Upload failed: ${err}`, 'error');
    }
  }

  /**
   * Clears the activity log.
   */
  function clearLog() {
    const el = document.getElementById('activity-log');
    if (el) el.innerHTML = '<div class="text-slate-500">// Log cleared.</div>';
  }

  /**
   * Prompts the user for confirmation via a custom modal, then deletes all
   * files in the local PEB cache directory via the PLMBridge host object.
   */
  async function clearCache() {
    const confirmed = await new Promise(resolve => {
      const modal     = document.getElementById('clear-cache-modal');
      const btnOk     = document.getElementById('clear-cache-confirm');
      const btnCancel = document.getElementById('clear-cache-cancel');
      const cleanup = (result) => {
        modal.classList.remove('flex');
        modal.classList.add('hidden');
        btnOk.removeEventListener('click', onOk);
        btnCancel.removeEventListener('click', onCancel);
        resolve(result);
      };
      const onOk     = () => cleanup(true);
      const onCancel = () => cleanup(false);
      btnOk.addEventListener('click', onOk);
      btnCancel.addEventListener('click', onCancel);
      modal.classList.remove('hidden');
      modal.classList.add('flex');
    });
    if (!confirmed) return;

    const bridge = getBridge();
    if (!bridge) { log('Bridge not available \u2013 cannot clear cache.', 'error'); return; }

    try {
      const result = await bridge.ClearCache();
      log(`Cache cleared: ${result}`, 'success');
      showToast(`Cache cleared: ${result}`, 'success');
    } catch (err) {
      log(`Failed to clear cache: ${err}`, 'error');
      showToast(`Cache clear failed: ${err}`, 'error');
    }
  }

  // ---- Keyboard shortcut (Enter in search box) -----------------------------

  document.addEventListener('DOMContentLoaded', () => {
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
      searchInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') filterTable();
      });
    }
  });

  // ---- Initialisation ------------------------------------------------------

  async function _init() {
    log('PLM Interface initialized.');
    log(`API endpoint: ${API_BASE}`);
    _renderTable(null);   // empty initial state
    await _checkBridge();
  }

  // Run after DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _init);
  } else {
    _init();
  }

  // Expose public API
  return {
    openInNX,
    saveToPEB,
    loadAttributes,
    resetAttributes,
    saveAttributes,
    filterTable,
    clearSearch,
    clearLog,
    clearCache
  };

})();
