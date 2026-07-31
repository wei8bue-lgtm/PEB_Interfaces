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
// Demo data – replace with a real PLM REST API call in production
// ---------------------------------------------------------------------------

const DEMO_PARTS = [
  {
    id:          'PRT-00042',
    description: 'Gehäusedeckel Pumpeneinheit',
    version:     'B',
    material:    'AlSi10Mg',
    status:      'Freigegeben',
    filePath:    'C:\\PLM_Cache\\PRT-00042_B.prt'
  },
  {
    id:          'PRT-00117',
    description: 'Antriebswelle Hauptgetriebe',
    version:     'C',
    material:    '42CrMo4',
    status:      'In Arbeit',
    filePath:    'C:\\PLM_Cache\\PRT-00117_C.prt'
  },
  {
    id:          'ASM-00008',
    description: 'Baugruppe Lüfterrad komplett',
    version:     'A',
    material:    'PA66-GF30',
    status:      'Freigegeben',
    filePath:    'C:\\PLM_Cache\\ASM-00008_A.prt'
  },
  {
    id:          'PRT-00203',
    description: 'Lagerdeckel hinten',
    version:     'A',
    material:    'GJL-250',
    status:      'Gesperrt',
    filePath:    'C:\\PLM_Cache\\PRT-00203_A.prt'
  },
  {
    id:          'PRT-00089',
    description: 'Distanzscheibe Wälzlager',
    version:     'D',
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
            '<span class="w-2 h-2 rounded-full bg-green-400"></span> NX verbunden';
        }
        log('Bridge verbunden – NX Add-In antwortet.', 'success');
      } catch (err) {
        _bridgeReady = false;
        if (statusEl) {
          statusEl.innerHTML =
            '<span class="w-2 h-2 rounded-full bg-red-400"></span> Bridge-Fehler';
        }
        log(`Bridge-Fehler: ${err}`, 'error');
      }
    } else {
      _bridgeReady = false;
      if (statusEl) {
        statusEl.innerHTML =
          '<span class="w-2 h-2 rounded-full bg-orange-400"></span> Standalone (Demo)';
      }
      log('WebView2-Bridge nicht verfügbar – läuft im Demo-Modus.', 'warn');
    }
  }

  // ---- Table rendering -----------------------------------------------------

  function _renderTable(parts) {
    const tbody    = document.getElementById('parts-table-body');
    const countEl  = document.getElementById('row-count');
    if (!tbody) return;

    if (parts.length === 0) {
      tbody.innerHTML =
        `<tr><td colspan="6"
               class="px-4 py-8 text-center text-sm text-slate-400">
           Keine Ergebnisse gefunden.
         </td></tr>`;
      if (countEl) countEl.textContent = '0 Ergebnisse';
      return;
    }

    tbody.innerHTML = parts.map(part => `
      <tr class="hover:bg-brand-light/40 cursor-default" data-id="${part.id}">
        <td class="px-4 py-3 font-mono text-xs font-semibold text-slate-700">
          ${part.id}
        </td>
        <td class="px-4 py-3 text-sm text-slate-700">${part.description}</td>
        <td class="px-4 py-3 text-sm text-slate-500">${part.version}</td>
        <td class="px-4 py-3 text-sm text-slate-500">${part.material}</td>
        <td class="px-4 py-3">${statusBadge(part.status)}</td>
        <td class="px-4 py-3 text-center">
          <button
            onclick="App.openInNX('${part.id}', '${part.filePath.replace(/\\/g, '\\\\')}')"
            class="rounded-lg bg-brand hover:bg-brand-dark text-white
                   px-3 py-1.5 text-xs font-medium transition shadow-sm
                   disabled:opacity-50 disabled:cursor-not-allowed">
            In NX öffnen
          </button>
        </td>
      </tr>
    `).join('');

    if (countEl) countEl.textContent = `${parts.length} Ergebnis${parts.length !== 1 ? 'se' : ''}`;
  }

  // ---- Public API ----------------------------------------------------------

  /**
   * Opens a CAD file in NX via the PLMBridge host object.
   * @param {string} fileId   PLM document identifier
   * @param {string} filePath Absolute path to the cached *.prt file
   */
  async function openInNX(fileId, filePath) {
    log(`Öffne in NX: ${fileId}  →  ${filePath}`);

    const bridge = getBridge();
    if (!bridge) {
      log('Demo-Modus: kein NX-Aufruf möglich. Bridge nicht verfügbar.', 'warn');
      return;
    }

    try {
      // WebView2 host-object methods return Promises automatically
      await bridge.OpenCADFileInNX(fileId, filePath);
      log(`NX: Datei '${fileId}' erfolgreich geöffnet.`, 'success');
    } catch (err) {
      log(`Fehler beim Öffnen in NX: ${err}`, 'error');
    }
  }

  /**
   * Loads the current CAD attributes from NX and populates the editor form.
   */
  async function loadAttributes() {
    log('Lade Attribute aus NX…');

    const bridge = getBridge();
    let json;

    if (bridge) {
      try {
        json = await bridge.GetCADAttributes();
        log('Attribute aus NX geladen.', 'success');
      } catch (err) {
        log(`Fehler beim Laden der Attribute: ${err}`, 'error');
        return;
      }
    } else {
      // Demo fallback – mirror DEMO_PARTS[0]
      json = JSON.stringify({
        partNumber:   'PRT-00042',
        description:  'Gehäusedeckel Pumpeneinheit',
        version:      'B',
        material:     'AlSi10Mg',
        lastModified: '2026-07-08T00:00:00Z'
      });
      log('Demo-Modus: Dummy-Attribute geladen.', 'warn');
    }

    try {
      _currentAttrs = JSON.parse(json);
      _populateForm(_currentAttrs);
    } catch (err) {
      log(`JSON-Parse-Fehler: ${err}`, 'error');
    }
  }

  function _populateForm(attrs) {
    const set = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val ?? '';
    };
    set('attr-partNumber',   attrs.partNumber);
    set('attr-description',  attrs.description);
    set('attr-version',      attrs.version);
    set('attr-material',     attrs.material);
    set('attr-lastModified', attrs.lastModified);
  }

  /**
   * Resets the form to the last loaded values.
   */
  function resetAttributes() {
    if (_currentAttrs) {
      _populateForm(_currentAttrs);
      log('Formular zurückgesetzt.');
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
      version:      get('attr-version'),
      material:     get('attr-material'),
      lastModified: new Date().toISOString()
    };

    const json = JSON.stringify(attrs);
    log(`Sende Attribute: ${json}`);

    const bridge = getBridge();
    if (bridge) {
      try {
        await bridge.SetCADAttributes(json);
        log('Attribute erfolgreich in NX gespeichert.', 'success');
        showBanner('save-banner');
        _currentAttrs = attrs;   // update local snapshot
      } catch (err) {
        log(`Fehler beim Speichern: ${err}`, 'error');
      }
    } else {
      log(`Demo-Modus: SetCADAttributes() nicht aufgerufen. Payload: ${json}`, 'warn');
      showBanner('save-banner');
    }
  }

  /**
   * Filters the parts table based on the search input.
   */
  function filterTable() {
    const query = (document.getElementById('search-input')?.value ?? '')
      .toLowerCase()
      .trim();

    if (!query) {
      _renderTable(_allParts);
      return;
    }

    const filtered = _allParts.filter(p =>
      p.id.toLowerCase().includes(query)          ||
      p.description.toLowerCase().includes(query) ||
      p.material.toLowerCase().includes(query)    ||
      p.status.toLowerCase().includes(query)
    );

    _renderTable(filtered);
    log(`Suche: "${query}" – ${filtered.length} Treffer.`);
  }

  /**
   * Clears the search input and shows all parts.
   */
  function clearSearch() {
    const el = document.getElementById('search-input');
    if (el) el.value = '';
    _renderTable(_allParts);
    log('Suche zurückgesetzt.');
  }

  /**
   * Clears the activity log.
   */
  function clearLog() {
    const el = document.getElementById('activity-log');
    if (el) el.innerHTML = '<div class="text-slate-500">// Log geleert.</div>';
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
    log('PLM Interface initialisiert.');
    _renderTable(_allParts);
    await _checkBridge();
    await loadAttributes();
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
    loadAttributes,
    resetAttributes,
    saveAttributes,
    filterTable,
    clearSearch,
    clearLog
  };

})();
