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

/**
 * Shows the part-selection modal and returns a Promise that resolves to the
 * selected part object { fileName, fullPath }, or null if the user cancels.
 * @param {{ fileName: string, fullPath: string }[]} parts
 */
function askSelectPart(parts) {
  return new Promise((resolve) => {
    const modal      = document.getElementById('part-select-modal');
    const listEl     = document.getElementById('part-select-list');
    const btnCancel  = document.getElementById('part-select-cancel');
    if (!modal) { resolve(null); return; }

    // Build one button per part
    listEl.innerHTML = parts.map((p, i) => `
      <button data-idx="${i}"
              class="w-full text-left rounded-lg border border-slate-200 hover:border-brand
                     hover:bg-brand-light/40 px-4 py-3 transition group">
        <div class="text-sm font-semibold text-slate-800 group-hover:text-brand-dark">
          ${p.fileName}
        </div>
        <div class="text-xs text-slate-400 mt-0.5 font-mono truncate">${p.fullPath}</div>
      </button>
    `).join('');

    modal.classList.remove('hidden');
    modal.classList.add('flex');

    const done = (result) => {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      listEl.innerHTML = '';
      btnCancel.onclick = null;
      resolve(result);
    };

    listEl.addEventListener('click', function onPick(e) {
      const btn = e.target.closest('button[data-idx]');
      if (!btn) return;
      listEl.removeEventListener('click', onPick);
      done(parts[parseInt(btn.dataset.idx, 10)]);
    }, { once: false });

    btnCancel.onclick = () => done(null);
  });
}

/**
 * Returns true when the revision may be edited (i.e. "Working" or equivalent).
 * Any other status (Released, Locked, Obsolete, …) is considered read-only.
 */
function isWritableStatus(status) {
  const n = (status ?? '').toLowerCase().trim();
  return ['working', 'in arbeit', 'in work', 'in progress', 'draft', 'open', 'new'].includes(n);
}

/** Returns the status badge HTML for a given status string. */
function statusBadge(status) {
  if (!status) return '<span class="text-slate-300 text-xs">—</span>';
  const n = status.toLowerCase().trim();
  let cls;
  if (['released', 'freigegeben', 'approved', 'active', 'released to production'].includes(n))
    cls = 'bg-green-100 text-green-700';
  else if (['working', 'in arbeit', 'in work', 'in progress', 'draft', 'open', 'new'].includes(n))
    cls = 'bg-yellow-100 text-yellow-700';
  else if (['locked', 'gesperrt', 'obsolete', 'cancelled', 'rejected', 'frozen', 'archived'].includes(n))
    cls = 'bg-red-100 text-red-700';
  else
    cls = 'bg-slate-100 text-slate-600';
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

  // Full unfiltered search result; null = no search yet
  let _allRows = null;

  function _clearFilterInputs() {
    ['filter-name', 'filter-material'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const sel = document.getElementById('filter-status');
    if (sel) sel.value = '';
  }

  function _populateStatusFilter(rows) {
    const sel = document.getElementById('filter-status');
    if (!sel) return;
    const statuses = [...new Set(rows.map(r => (r.status ?? '').trim()).filter(Boolean))].sort();
    sel.innerHTML = '<option value="">All statuses</option>' +
      statuses.map(s => `<option value="${s}">${s}</option>`).join('');
  }

  function _renderFiltered(rows) {
    const tbody   = document.getElementById('parts-table-body');
    const countEl = document.getElementById('row-count');
    if (!tbody) return;

    if (rows.length === 0) {
      tbody.innerHTML =
        `<tr><td colspan="6"
               class="px-4 py-8 text-center text-sm text-slate-400">
           No design matched the active filters.
         </td></tr>`;
      if (countEl) countEl.textContent = '0 results';
      return;
    }

    tbody.innerHTML = rows.map(part => `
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
            onclick="App.openInNX('${part.id}', '${part.revisionApiId}', '${(part.status ?? '').replace(/'/g, '')}', '${(part.revision ?? '').replace(/'/g, '')}')"
            class="rounded-lg bg-brand hover:bg-brand-dark text-white
                   px-3 py-1.5 text-xs font-medium transition shadow-sm
                   disabled:opacity-50 disabled:cursor-not-allowed">
            Open in NX
          </button>
        </td>
      </tr>
    `).join('');

    if (countEl) countEl.textContent = `${rows.length} result${rows.length !== 1 ? 's' : ''}`;
  }

  /**
   * Special sentinel: null = initial state (no search yet),
   *                   []   = search returned no results.
   */
  function _renderTable(parts) {
    const filtersEl = document.getElementById('table-filters');
    const tbody     = document.getElementById('parts-table-body');
    const countEl   = document.getElementById('row-count');

    if (parts === null) {
      _allRows = null;
      if (filtersEl) filtersEl.classList.add('hidden');
      _clearFilterInputs();
      if (tbody) tbody.innerHTML =
        `<tr><td colspan="6"
               class="px-4 py-10 text-center text-sm text-slate-400">
           Enter a Design ID and start the search.
         </td></tr>`;
      if (countEl) countEl.textContent = '';
      return;
    }

    if (parts.length === 0) {
      _allRows = null;
      if (filtersEl) filtersEl.classList.add('hidden');
      _clearFilterInputs();
      if (tbody) tbody.innerHTML =
        `<tr><td colspan="6"
               class="px-4 py-8 text-center text-sm text-slate-400">
           No design found.
         </td></tr>`;
      if (countEl) countEl.textContent = '0 results';
      return;
    }

    _allRows = parts;
    if (filtersEl) filtersEl.classList.remove('hidden');
    _populateStatusFilter(parts);
    _renderFiltered(parts);
  }

  function applyTableFilters() {
    if (!_allRows) return;
    const name     = (document.getElementById('filter-name')?.value     ?? '').toLowerCase().trim();
    const material = (document.getElementById('filter-material')?.value ?? '').toLowerCase().trim();
    const status   = (document.getElementById('filter-status')?.value   ?? '').trim();
    const filtered = _allRows.filter(r =>
      (!name     || (r.description ?? '').toLowerCase().includes(name)) &&
      (!material || (r.material    ?? '').toLowerCase().includes(material)) &&
      (!status   || (r.status      ?? '').trim() === status)
    );
    _renderFiltered(filtered);
  }

  function clearTableFilters() {
    _clearFilterInputs();
    if (_allRows) _renderFiltered(_allRows);
  }

  // ---- PEB API search -------------------------------------------------------

  /**
   * Returns the DESIGN_NX datasets for a given revision.
   * Uses embedded datasets when already present (avoids an extra round-trip).
   * Falls back to GET .../datasets if not embedded.
   * Returns [] on error or when no DESIGN_NX dataset exists.
   */
  async function _fetchRevisionNxDatasets(dId, revId, embeddedDatasets) {
    let datasets = Array.isArray(embeddedDatasets) ? embeddedDatasets : null;
    if (!datasets) {
      try {
        const resp = await fetch(
          `${API_BASE}/api/v1/designs/${encodeURIComponent(dId)}/revisions/${encodeURIComponent(revId)}/datasets`,
          { credentials: 'include', headers: { 'Accept': 'application/json' } });
        if (!resp.ok) return [];
        const data = await resp.json();
        datasets = Array.isArray(data) ? data : (data.content ?? data.datasets ?? data.data ?? []);
      } catch {
        return [];
      }
    }
    return datasets.filter(d => {
      const cat  = (d.categoryKey ?? d.category ?? '').toUpperCase();
      const name = (d.fileName ?? d.name ?? '').toLowerCase();
      return cat === 'DESIGN_NX' || name.endsWith('.prt');
    });
  }

  /**
   * Searches the PEB database via direct fetch() (credentials: 'include').
   * WebView2 handles Basic-Auth automatically (shows credential dialog on first request,
   * then reuses the JSESSIONID session cookie).
   * CORS is bypassed via --disable-web-security in the WebView2 browser args.
   */
  /** Builds a case-insensitive tester from a plain or wildcard string. */
  function _makeTermMatcher(query) {
    if (query.includes('*')) {
      const re = new RegExp(
        '^' + query.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
      return s => re.test(s ?? '');
    }
    const lq = query.toLowerCase();
    return s => (s ?? '').toLowerCase().includes(lq);
  }

  async function _searchFromApi(query) {
    const opts = {
      credentials: 'include',
      headers: { 'Accept': 'application/json' }
    };

    // Route: DS ID pattern → existing paths; anything else → name/material search.
    const isDesignId = /^DS[\dA-Z*?]*$/i.test(query);

    // -- Name / Material search -----------------------------------------------
    if (!isDesignId) {
      const matches = _makeTermMatcher(query);
      // The API's ?search= param only matches Design IDs, not names or materials.
      // Fetch all designs with a high limit and rely on client-side filtering.
      let rawDesigns;
      try {
        const resp = await fetch(
          `${API_BASE}/api/v1/designs?limit=1000`, opts);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        rawDesigns = Array.isArray(data) ? data : (data.content ?? data.designs ?? data.data ?? []);
      } catch (err) {
        log(`Name/material search error: ${err.message}`, 'error');
        _renderTable([]);
        return;
      }

      if (rawDesigns.length === 0) {
        _renderTable([]);
        log(`No designs found.`, 'warn');
        return;
      }

      const allRows = [];
      await Promise.all(rawDesigns.map(async d => {
        const dId   = d.id ?? d.designId ?? '';
        const dName = d.name ?? d.description ?? dId;
        let revisions = [];
        try {
          const rResp = await fetch(
            `${API_BASE}/api/v1/designs/${encodeURIComponent(dId)}/revisions`, opts);
          if (rResp.ok) {
            const rData = await rResp.json();
            revisions = Array.isArray(rData)
              ? rData : (rData.content ?? rData.revisions ?? rData.data ?? []);
          }
        } catch { /* skip */ }

        await Promise.all(revisions.map(async rev => {
          const revId    = String(rev.id ?? rev.revisionId ?? rev.revision ?? '');
          const material = rev.material ?? rev.materialName ?? rev.materialDescription ?? '';
          if (!revId) return;

          // Require DESIGN_NX dataset
          const nxDs = await _fetchRevisionNxDatasets(dId, revId, rev.datasets);
          if (nxDs.length === 0) return;

          // Keep row only if name OR material matches the search term
          if (!matches(dName) && !matches(dId) && !matches(material)) return;

          allRows.push({
            id:            dId,
            description:   dName,
            revision:      String(rev.revision ?? rev.revisionId ?? rev.version ?? rev.id ?? ''),
            revisionApiId: revId,
            material,
            status:        rev.releaseStatus ?? rev.statusDisplay ?? rev.status ?? rev.state ?? rev.workflowState ?? '',
          });
        }));
      }));

      if (allRows.length === 0) {
        _renderTable([]);
        log(`No NX revisions matched name/material "${query}".`, 'warn');
        return;
      }
      _renderTable(allRows);
      log(`${allRows.length} NX revision(s) matching name/material "${query}".`, 'success');
      return;
    }

    const designId = query;

    // -- DS ID wildcard search ------------------------------------------------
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

        // Only include revisions that have at least one DESIGN_NX dataset.
        if (revisions.length > 0) {
          await Promise.all(revisions.map(async rev => {
            const revId = String(rev.id ?? rev.revisionId ?? rev.revision ?? '');
            if (!revId) return;
            const nxDs = await _fetchRevisionNxDatasets(dId, revId, rev.datasets);
            if (nxDs.length === 0) return;
            allRows.push({
              id:            dId,
              description:   dName,
              revision:      String(rev.revision ?? rev.revisionId ?? rev.version ?? rev.id ?? ''),
              revisionApiId: revId,
              material:      rev.material ?? rev.materialName ?? rev.materialDescription ?? '',
              status:        rev.releaseStatus ?? rev.statusDisplay ?? rev.status ?? rev.state ?? rev.workflowState ?? '',
            });
          }));
        }
      }));

      if (allRows.length === 0) {
        _renderTable([]);
        log(`No revisions with NX datasets (DESIGN_NX) matched "${designId}".`, 'warn');
        return;
      }
      _renderTable(allRows);
      log(`${allRows.length} NX revision(s) across ${designs.length} design(s) for "${designId}".`, 'success');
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

    // -- 3. Filter revisions to those with DESIGN_NX datasets & map to table
    const rows = [];
    for (const rev of revisions) {
      const revId = String(rev.revisionId ?? rev.id ?? '');
      const nxDs  = await _fetchRevisionNxDatasets(designId, revId, rev.datasets);
      if (nxDs.length === 0) continue;
      rows.push({
        id:            design.id ?? design.designId ?? designId,
        description:   designName,
        revision:      String(rev.revision ?? rev.revisionId ?? rev.version ?? rev.id ?? ''),
        revisionApiId: revId,
        material:      rev.material ?? rev.materialName ?? rev.materialDescription ?? '',
        status:        rev.releaseStatus ?? rev.statusDisplay ?? rev.status ?? rev.state ?? rev.workflowState ?? '',
      });
    }

    if (rows.length === 0) {
      _renderTable([]);
      log(`Design "${designId}" has no revisions with NX datasets (DESIGN_NX).`, 'warn');
      return;
    }
    _renderTable(rows);
    log(`${rows.length} NX revision(s) for "${designId}" loaded.`, 'success');
  }

  // ---- Assembly helpers ---------------------------------------------------

  /**
   * Downloads a single component's .prt to cache (skips if already cached).
   * Returns the local path, or null if no .prt dataset found / download failed.
   */
  async function _downloadPrtToCache(bridge, designId, revisionId, revisionStr = '') {
    const opts = { credentials: 'include', headers: { 'Accept': 'application/json' } };

    // Get datasets via revisions endpoint (datasets are embedded in revision objects)
    let prtDataset = null;
    try {
      const dsUrl = `${API_BASE}/api/v1/designs/${encodeURIComponent(designId)}/revisions/${encodeURIComponent(revisionId)}/datasets`;
      const resp = await fetch(dsUrl, opts);
      if (resp.ok) {
        const data = await resp.json();
        const datasets = Array.isArray(data)
          ? data : (data.content ?? data.datasets ?? data.data ?? []);
        // Prefer DESIGN_NX category; pick newest
        const prtList = datasets.filter(d => {
          const cat  = (d.categoryKey ?? d.category ?? '').toUpperCase();
          const name = (d.fileName ?? d.name ?? '').toLowerCase();
          return (cat === 'DESIGN_NX' || cat.includes('NX')) && name.endsWith('.prt');
        });
        prtList.sort((a, b) => {
          const ta = new Date(a.createdDate ?? a.createdAt ?? a.created ?? 0).getTime();
          const tb = new Date(b.createdDate ?? b.createdAt ?? b.created ?? 0).getTime();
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

    // Local filename: {ID}_{revision}.prt to avoid collisions between revisions
    const fileName = revisionStr
      ? `${designId}_${revisionStr}.prt`
      : (prtDataset.fileName ?? prtDataset.name ?? `${designId}.prt`);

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
      await _downloadPrtToCache(bridge, cDesignId, String(cRevId), String(child.revision ?? ''));
      // Skip recursion if API already tells us this node has no children
      if (child.isLeaf === true || child.childCount === 0) continue;
      await _downloadAssemblyTree(bridge, cDesignId, String(cRevId), visited, depth + 1);
    }
  }

  // ---- Public API ----------------------------------------------------------

  /**
   * Opens a CAD file in NX via the PLMBridge host object.
   * @param {string} status   - releaseStatus of the revision; non-Working → read-only
   * @param {string} revision - display revision string (e.g. "01"); used for local filename
   */
  /**
   * Fetches the PEB design and writes its attributes into the currently open
   * NX part (category "PEB Interface").  Non-blocking – logs warnings on error.
   */
  async function _writePEBAttributesToNX(bridge, designId) {
    const opts = { credentials: 'include', headers: { Accept: 'application/json' } };
    try {
      const resp = await fetch(
        `${API_BASE}/api/v1/designs/${encodeURIComponent(designId)}`, opts);
      if (!resp.ok) {
        log(`PEB-Attribute: GET design fehlgeschlagen (HTTP ${resp.status})`, 'warn');
        return;
      }
      const raw = await resp.json();
      const design = raw.design ?? raw;
      log(`PEB department = "${design.department ?? '(leer/nicht vorhanden)'}"  |  name = "${design.name ?? ''}"`);

      const dept = (design.department ?? '').trim();
      if (dept) {
        const result = await bridge.SetPEBDepartment(dept);
        if ((result ?? '').startsWith('OK')) {
          log(`NX-Attribut PEB_Department = "${dept}" gesetzt (${result}).`, 'success');
        } else {
          log(`PEB_Department: ${result}`, 'warn');
        }
      } else {
        log('PEB_Department: kein Department-Wert in PEB vorhanden.', 'warn');
      }
    } catch (err) {
      log(`PEB-Attribute konnten nicht geschrieben werden: ${err}`, 'warn');
    }
  }

  async function _checkMaterialMatch(bridge, designId, revisionApiId) {
    const row = (_allRows ?? []).find(r => r.id === designId && r.revisionApiId === revisionApiId);
    const pebMaterial = (row?.material ?? '').trim();
    if (!pebMaterial) return;
    try {
      const nxMaterial = ((await bridge.GetMaterialAttribute()) ?? '').trim();
      log(`Material-Check: NX="${nxMaterial}" | PEB="${pebMaterial}"`);
      if (!nxMaterial) {
        const msg = `Material in NX nicht gefunden. PEB erwartet "${pebMaterial}".`;
        log(msg, 'warn');
        showToast(msg, 'warn', 10000);
      } else {
        const nx = nxMaterial.toLowerCase();
        const peb = pebMaterial.toLowerCase();
        // Flexible match: exact, or one value is a leading prefix of the other.
        // Handles the common case where NX stores "S235JR" while PEB has "S235JR (Baustahl)".
        const isMatch = nx === peb || peb.startsWith(nx + ' ') || nx.startsWith(peb + ' ');
        if (!isMatch) {
          const msg = `Material-Abweichung: NX="${nxMaterial}" | PEB="${pebMaterial}"`;
          log(msg, 'warn');
          showToast(msg, 'warn', 10000);
        } else {
          log(`Material OK: "${nxMaterial}"`, 'success');
        }
      }
    } catch (err) {
      log(`Material-Check fehlgeschlagen: ${err}`, 'warn');
    }
  }

  async function openInNX(designId, revisionApiId, status, revision = '') {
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
          // Require DESIGN_NX category; pick newest if multiple
          const prtList = datasets.filter(d => {
            const cat  = (d.categoryKey ?? d.category ?? '').toUpperCase();
            const name = (d.fileName ?? d.name ?? d.file ?? d.originalFileName ?? '').toLowerCase();
            return (cat === 'DESIGN_NX' || cat.includes('NX')) && name.endsWith('.prt');
          });
          // Always use the most recently uploaded dataset
          prtList.sort((a, b) => {
            const ta = new Date(a.createdDate ?? a.createdAt ?? a.created ?? 0).getTime();
            const tb = new Date(b.createdDate ?? b.createdAt ?? b.created ?? 0).getTime();
            return tb - ta; // descending → newest first
          });
          prtDataset = prtList[0] ?? null;
        }
      } catch (err) {
        log(`Dataset lookup error: ${err.message}`, 'error');
      }
    }

    if (!prtDataset) {
      const msg = `No NX dataset (category "Design NX") found for "${designId}" revision "${revisionApiId}".`;
      log(msg, 'warn');
      showToast(msg, 'warn');
      return;
    }

    // -- 2. Build download URL and local filename --------------------------------
    // Local cache uses {ID}_{revision}.prt so two revisions never overwrite each other.
    const fileName  = revision
      ? `${designId}_${revision}.prt`
      : (prtDataset.fileName ?? prtDataset.name ?? `${designId}.prt`);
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
          const writable = isWritableStatus(status);
          if (writable) {
            await bridge.OpenCADFileInNX(designId, localPath);
            log(`NX: "${fileName}" opened (cached).`, 'success');
            showToast(`"${fileName}" opened in NX (cached).`, 'success');
          } else {
            await bridge.OpenCADFileReadOnlyInNX(designId, localPath);
            log(`NX: "${fileName}" opened READ-ONLY (status: ${status || '?'}).`, 'warn');
            showToast(`"${fileName}" opened read-only \u2014 status is "${status || '?'}".`, 'warn', 7000);
          }
          await _writePEBAttributesToNX(bridge, designId);
          await _checkMaterialMatch(bridge, designId, revisionApiId);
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

    // -- 7. Open in NX (read-only if status is not Working) ----------------
    try {
      const writable = isWritableStatus(status);
      if (writable) {
        await bridge.OpenCADFileInNX(designId, localPath);
        log(`NX: "${fileName}" opened.`, 'success');
        showToast(`"${fileName}" opened in NX.`, 'success');
      } else {
        await bridge.OpenCADFileReadOnlyInNX(designId, localPath);
        log(`NX: "${fileName}" opened READ-ONLY (status: ${status || '?'}).`, 'warn');
        showToast(`"${fileName}" opened read-only — status is "${status || '?'}".`, 'warn', 7000);
      }
      await _writePEBAttributesToNX(bridge, designId);
      await _checkMaterialMatch(bridge, designId, revisionApiId);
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
  async function saveToPEB(forceCreate = false) {
    const bridge = getBridge();
    if (!bridge) { log('Bridge not available \u2013 cannot save to PEB.', 'error'); return; }

    const opts = { credentials: 'include', headers: { Accept: 'application/json' } };

    // 1. Determine which part to save
    //    If more than one part is open in NX, ask the user to pick one.
    let selectedFullPath = null;
    try {
      const openPartsJson = await bridge.GetOpenParts();
      const openParts     = JSON.parse(openPartsJson);

      if (openParts.length === 0) {
        const msg = 'No saved NX part found. Please save the part in NX first (Ctrl+S).';
        log(msg, 'error');
        showToast(msg, 'error');
        return;
      }

      if (openParts.length === 1) {
        selectedFullPath = openParts[0].fullPath;
      } else {
        log(`${openParts.length} parts open \u2013 showing selection dialog.`, 'info');
        const picked = await askSelectPart(openParts);
        if (!picked) { log('Part selection cancelled.'); return; }
        selectedFullPath = picked.fullPath;
        log(`Selected: "${picked.fileName}"`);
      }
    } catch (err) {
      log(`Cannot query open parts: ${err}`, 'error');
      showToast(`Cannot query open parts: ${err}`, 'error');
      return;
    }

    // 2. Block save if the file was opened read-only (non-Working status)
    try {
      const readOnly = await bridge.IsFileReadOnly(selectedFullPath);
      if (readOnly) {
        const msg = `Cannot save to PEB: "${selectedFullPath.split('\\').pop()}" is read-only. Only parts with status "Working" can be saved.`;
        log(msg, 'error');
        showToast(msg, 'error', 8000);
        return;
      }
    } catch (err) {
      log(`Read-only check failed: ${err}`, 'warn');
    }

    // 2b. Material check (non-blocking)
    try {
      const nxMaterial = ((await bridge.GetMaterialAttribute()) ?? '').trim();
      if (!nxMaterial) {
        const msg = 'Hinweis: In NX ist kein Material zugewiesen. Das Bauteil wird trotzdem gespeichert.';
        log(msg, 'warn');
        showToast(msg, 'warn', 8000);
      } else {
        log(`Material beim Speichern: "${nxMaterial}"`);
        // Compare NX material with the PEB design's expected material.
        // DS ID is embedded in the filename (e.g. DS00000001_01.prt).
        // 1st: check _allRows (no API call); 2nd: fetch single design from API.
        const fileBase  = selectedFullPath.split(/[\\/]/).pop() ?? '';
        const dsIdMatch = fileBase.match(/^(DS\d+)(?:_[^.]+)?\.prt$/i);
        if (dsIdMatch) {
          const dsId = dsIdMatch[1].toUpperCase();
          let pebMaterial = (_allRows?.find(r => r.id === dsId)?.material ?? '').trim();
          if (!pebMaterial) {
            try {
              const resp = await fetch(
                `${API_BASE}/api/v1/designs/${encodeURIComponent(dsId)}`, opts);
              if (resp.ok) {
                const design = await resp.json();
                pebMaterial  = (design.material ?? design.materialName ?? '').trim();
              }
            } catch { /* ignore – comparison is optional */ }
          }
          if (pebMaterial) {
            const nx  = nxMaterial.toLowerCase();
            const peb = pebMaterial.toLowerCase();
            const isMatch = nx === peb || peb.startsWith(nx + ' ') || nx.startsWith(peb + ' ');
            if (!isMatch) {
              const msg = `Hinweis: Material-Abweichung – NX: "${nxMaterial}" | PEB: "${pebMaterial}". Das Bauteil wird trotzdem gespeichert.`;
              log(msg, 'warn');
              showToast(msg, 'warn', 10000);
            }
          }
        }
      }
    } catch (matErr) {
      log(`Material-Prüfung übersprungen: ${matErr}`, 'warn');
    }

    // 3. Read selected part from disk
    log(`Reading "${selectedFullPath}"\u2026`);
    showToast('Reading NX part\u2026', 'info', 10000);
    let fileName, base64Data, sizeBytes;
    try {
      const raw  = await bridge.GetPartAsBase64(selectedFullPath);
      const info = JSON.parse(raw);
      fileName   = info.fileName;
      base64Data = info.base64;
      sizeBytes  = info.sizeBytes ?? 0;
      log(`Read "${fileName}" (${(sizeBytes / 1024).toFixed(1)} KB)`);
    } catch (err) {
      log(`Cannot read NX part: ${err}`, 'error');
      showToast(`Cannot read NX part: ${err}`, 'error');
      return;
    }

    // Detect whether the file is already associated with a PEB design
    // Matches DS00000001.prt (legacy) or DS00000001_01.prt (with revision) → update mode
    // forceCreate=true skips the update path and always creates a new design.
    const existingDsMatch = fileName.match(/^(DS\d+)(?:_([^.]+))?\.prt$/i);
    const isUpdate        = !forceCreate && !!existingDsMatch;

    let newDesignId, revisionId, revisionStr = '01', existingDatasets = [];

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
      revisionId  = rev.revisionId ?? rev.id;
      revisionStr = String(rev.revision ?? '01');
      if (revisionId == null) throw new Error('Cannot determine revision ID');
      // Datasets are embedded in the revision object – no extra API call needed
      existingDatasets = Array.isArray(rev.datasets) ? rev.datasets : [];
      log(`Revision ID: ${revisionId} (rev "${revisionStr}", ${existingDatasets.length} existing dataset(s))`);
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
    const uploadName = `${newDesignId}_${revisionStr}.prt`;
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

      // 5b. Thumbnail: delete existing (always replaced – no versioning), then upload new.
      try {
        // Delete all previous THUMBNAIL datasets for this revision
        const prevThumbs = existingDatasets.filter(d =>
          (d.categoryKey ?? '').toUpperCase() === 'THUMBNAIL');
        for (const ds of prevThumbs) {
          const dsId = ds.datasetId ?? ds.id;
          if (!dsId) continue;
          const r = await fetch(`${API_BASE}/api/v1/datasets/${encodeURIComponent(dsId)}`,
            { method: 'DELETE', credentials: 'include' });
          if (r.ok) log(`Deleted old thumbnail "${ds.fileName ?? dsId}".`);
        }

        log('Capturing NX screenshot for thumbnail\u2026');
        const screenshotB64 = await bridge.GetScreenshotAsBase64();

        const rawBin   = atob(screenshotB64);
        const rawBytes = new Uint8Array(rawBin.length);
        for (let i = 0; i < rawBin.length; i++) rawBytes[i] = rawBin.charCodeAt(i);
        const thumbBlob = new Blob([rawBytes], { type: 'image/jpeg' });
        const thumbName = `${newDesignId}_${revisionStr}_thumbnail.jpg`;

        const thumbForm = new FormData();
        thumbForm.append('revisionId',   String(revisionId));
        thumbForm.append('revisionType', 'DESIGN');
        thumbForm.append('category',     'THUMBNAIL');
        thumbForm.append('thumbnail',    'true');
        thumbForm.append('file', thumbBlob, thumbName);

        const thumbResp = await fetch(`${API_BASE}/api/v1/datasets/upload`, {
          method: 'POST',
          credentials: 'include',
          body: thumbForm
        });
        if (thumbResp.ok) {
          log('Thumbnail uploaded.', 'success');
        } else {
          const txt = await thumbResp.text().catch(() => '');
          log(`Thumbnail upload failed (HTTP ${thumbResp.status}): ${txt.slice(0, 120)}`, 'warn');
        }
      } catch (thumbErr) {
        log(`Thumbnail upload skipped: ${thumbErr}`, 'warn'); // non-fatal
      }

      // 5c. JT export: only when the checkbox is checked; always replaces existing (no versioning).
      if (document.getElementById('opt-export-jt')?.checked) {
        try {
          // Delete all previous RENDERING_JT datasets for this revision
          const prevJt = existingDatasets.filter(d =>
            (d.categoryKey ?? '').toUpperCase() === 'DESIGN_JT');
          for (const ds of prevJt) {
            const dsId = ds.datasetId ?? ds.id;
            if (!dsId) continue;
            const r = await fetch(`${API_BASE}/api/v1/datasets/${encodeURIComponent(dsId)}`,
              { method: 'DELETE', credentials: 'include' });
            if (r.ok) log(`Deleted old JT dataset "${ds.fileName ?? dsId}".`);
          }

          log('Exporting JT from NX\u2026');
          const jtBase64 = await bridge.ExportJtAsBase64();

          const jtBin   = atob(jtBase64);
          const jtBytes = new Uint8Array(jtBin.length);
          for (let i = 0; i < jtBin.length; i++) jtBytes[i] = jtBin.charCodeAt(i);
          const jtBlob = new Blob([jtBytes], { type: 'application/octet-stream' });
          const jtName = `${newDesignId}_${revisionStr}.jt`;

          const jtForm = new FormData();
          jtForm.append('revisionId',   String(revisionId));
          jtForm.append('revisionType', 'DESIGN');
          jtForm.append('category',     'DESIGN_JT');
          jtForm.append('file', jtBlob, jtName);

          const jtResp = await fetch(`${API_BASE}/api/v1/datasets/upload`, {
            method: 'POST',
            credentials: 'include',
            body: jtForm
          });
          if (jtResp.ok) {
            log('JT file uploaded.', 'success');
          } else {
            const txt = await jtResp.text().catch(() => '');
            log(`JT upload failed (HTTP ${jtResp.status}): ${txt.slice(0, 120)}`, 'warn');
          }
        } catch (jtErr) {
          log(`JT export/upload skipped: ${jtErr}`, 'warn'); // non-fatal
        }
      }

      // 5d. Sync PEB design attributes ↔ NX (non-blocking)
      // One GET for all attribute work: write department → NX, write mass → PEB.
      try {
        const getResp = await fetch(
          `${API_BASE}/api/v1/designs/${encodeURIComponent(newDesignId)}`, opts);
        if (!getResp.ok)
          throw new Error(`GET design failed (HTTP ${getResp.status})`);
        const getRaw = await getResp.json();
        const designData = getRaw.design ?? getRaw;
        log(`Design-Felder vom Server: ${Object.keys(designData).join(', ')}`);

        // -- Department → NX part property (category "PEB Interface") --
        const dept = (designData.department ?? '').trim();
        if (dept) {
          try {
            const result = await bridge.SetPEBDepartment(dept);
            if ((result ?? '').startsWith('OK')) {
              log(`NX-Attribut PEB_Department = "${dept}" gesetzt (${result}).`, 'success');
            } else {
              log(`PEB_Department: ${result}`, 'warn');
            }
          } catch (deptErr) {
            log(`PEB_Department konnte nicht gesetzt werden: ${deptErr}`, 'warn');
          }
        }

        // -- Mass → PEB design field --
        try {
          const massStr = ((await bridge.GetMassKg()) ?? '').trim();
          const massVal = parseFloat(massStr);
          if (massStr && massVal > 0) {
            const massForPEB = massVal.toFixed(1);
            log(`Masse: ${massVal.toFixed(3)} kg – wird nach PEB geschrieben (${massForPEB})…`);

            const putBody = {
              name:       designData.name       ?? newDesignId,
              department: designData.department ?? 'NX',
              mass:       massForPEB,
              material:   designData.material   || null
            };
            log(`PUT body: ${JSON.stringify(putBody)}`);

            const putResp = await fetch(
              `${API_BASE}/api/designs/${encodeURIComponent(newDesignId)}`,
              {
                method: 'PUT',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(putBody)
              });
            if (putResp.ok) {
              log(`Masse "${massForPEB} kg" in PEB gespeichert.`, 'success');
            } else {
              const txt = await putResp.text().catch(() => '');
              log(`Masse konnte nicht gespeichert werden (HTTP ${putResp.status}): ${txt}`, 'warn');
            }
          } else if (!massStr) {
            log('Masse konnte nicht berechnet werden (kein Material oder kein K\xf6rper?).', 'warn');
          }
        } catch (massErr) {
          log(`Masse-Attribut \xfcbersprungen: ${massErr}`, 'warn');
        }
      } catch (syncErr) {
        log(`PEB-Attribut-Sync \xfcbersprungen: ${syncErr}`, 'warn');
      }

      if (isUpdate) {
        log(`Updated design "${newDesignId}" in PEB.`, 'success');
        showToast(`Updated "${newDesignId}" in PEB`, 'success');
      } else {
        log(`Saved to PEB: design "${newDesignId}", file "${uploadName}".`, 'success');
        showToast(`Saved to PEB as "${newDesignId}"`, 'success');

        // 6. Rename part in NX to DS ID + revision so future saves update the same design
        try {
          const newPath = await bridge.SavePartAsDsId(newDesignId, revisionStr);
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
   * Always creates a new PEB design from the current NX part,
   * even when the file already has a DS ID ("Save as new design").
   */
  function saveAsToPEB() { return saveToPEB(true); }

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
      // Result contains "X file(s) in use by NX were skipped" when locked files exist
      const hasSkipped = result.toLowerCase().includes('skipped');
      log(`Cache cleared: ${result}`, hasSkipped ? 'warn' : 'success');
      showToast(`Cache cleared: ${result}`, hasSkipped ? 'warn' : 'success');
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

  /**
   * Reads position and orientation of every component in the currently open
   * NX assembly (all levels) and prints them to the Activity Log.
   */
  async function showAssemblyTransforms() {
    const bridge = getBridge();
    if (!bridge) { log('Bridge nicht verfügbar.', 'error'); return; }

    log('Lese Baugruppen-Komponenten…');
    let components;
    try {
      const json = await bridge.GetAssemblyComponentTransforms();
      components = JSON.parse(json);
    } catch (err) {
      log(`Fehler beim Lesen der Komponenten-Transforms: ${err}`, 'error');
      return;
    }

    if (!components || components.length === 0) {
      log('Keine Baugruppenkomponenten gefunden. Ist das aktive Part ein Assembly?', 'warn');
      return;
    }

    log(`${components.length} Komponente(n) gefunden:`, 'success');
    for (const c of components) {
      const pad = '  '.repeat(c.depth); // non-breaking spaces for indent
      log(`${pad}[L${c.depth}] ${c.name}  (${c.fileName || '–'})`);
      log(`${pad}  XYZ: x=${c.x}  y=${c.y}  z=${c.z}`);
      log(`${pad}  I:   (${c.iX}, ${c.iY}, ${c.iZ})`);
      log(`${pad}  J:   (${c.jX}, ${c.jY}, ${c.jZ})`);
      log(`${pad}  K:   (${c.kX}, ${c.kY}, ${c.kZ})`);
    }
  }

  // Expose public API
  return {
    openInNX,
    saveToPEB,
    saveAsToPEB,
    loadAttributes,
    resetAttributes,
    saveAttributes,
    filterTable,
    clearSearch,
    clearLog,
    clearCache,
    applyTableFilters,
    clearTableFilters,
    showAssemblyTransforms
  };

})();
