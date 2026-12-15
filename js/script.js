(function () {
  "use strict";

  var STORAGE_CODE_KEY = 'mini_playground_code_v1';
  var STORAGE_SETTINGS_KEY = 'mini_playground_settings_v1';
  var MONACO_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min';

  // ---------- Deteksi perangkat ----------
  // Kombinasi UA + touch + lebar layar, supaya tablet/iPad (UA-nya sering menyamar sbg desktop)
  // tetap terdeteksi sebagai "mobile" kalau memang layar sempit & pakai touch.
  function detectMobile() {
    var ua = navigator.userAgent || '';
    var uaIsMobile = /Android|iPhone|iPod|Windows Phone|BlackBerry|IEMobile|Opera Mini/i.test(ua);
    var isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    var narrowScreen = Math.min(window.innerWidth, window.innerHeight) <= 820;
    return uaIsMobile || (isTouch && narrowScreen);
  }
  var IS_MOBILE = detectMobile();

  var DEFAULT_CODE = {
    html: '<div class="wrap">\n  <h1>Halo! 👋</h1>\n  <p>Tempel kode HTML kamu di sini, atau coba Emmet:\n    ketik <code>div.card&gt;h2+p</code> lalu tekan <kbd>Tab</kbd>.</p>\n  <button id="btn">Klik aku</button>\n</div>',
    css: 'body{\n  margin:0;\n  min-height:100vh;\n  display:flex;\n  align-items:center;\n  justify-content:center;\n  font-family:system-ui,sans-serif;\n  background:#0f172a;\n  color:#e2e8f0;\n}\n.wrap{\n  text-align:center;\n  padding:32px;\n}\nbutton{\n  padding:10px 18px;\n  border:0;\n  border-radius:8px;\n  background:#4f8cff;\n  color:#fff;\n  font-size:14px;\n  cursor:pointer;\n}',
    javascript: "document.getElementById('btn').addEventListener('click', function(){\n  alert('Preview berjalan real-time!');\n});"
  };
  var DEFAULT_SETTINGS = { theme: 'dark', tabSize: 2 };

  // ---------- toast ----------
  function toast(type, message) {
    var el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = message;
    document.getElementById('toastContainer').appendChild(el);
    setTimeout(function () {
      el.style.transition = 'opacity .25s';
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 260);
    }, 2400);
  }
  $(document).ready(function() {
    $(document).on('keydown', function(e) {
      if (e.ctrlKey || e.metaKey) {

        if (e.key === 's' || e.key === 'S') {
          e.preventDefault(); 
          console.log('Shortcut terdeteksi: Simpan (Save)');
          saveCode();
        }

        if (e.key === ',') {
          e.preventDefault(); // Mencegah aksi default browser
          console.log('Shortcut terdeteksi: Pengaturan (Settings)');
          settingsModal.classList.remove('hidden');
          closeNavPanel();
        }
      }
    });
  });

  function debounce(fn, wait) {
    var t;
    return function () {
      var args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, wait);
    };
  }

  // ---------- state ----------
  var settings = loadSettings();
  var codeState = null; // diisi async dari IndexedDB sebelum editor dimulai
  var autoRunEnabled = true;
  applyTheme(settings.theme);

  function loadSettings() {
    try {
      var raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
      if (!raw) return Object.assign({}, DEFAULT_SETTINGS);
      var parsed = JSON.parse(raw);
      return Object.assign({}, DEFAULT_SETTINGS, parsed);
    } catch (e) { return Object.assign({}, DEFAULT_SETTINGS); }
  }
  // ---------- IndexedDB (penyimpanan kode, kapasitas jauh lebih besar dari localStorage) ----------
  var CodeDB = (function () {
    var DB_NAME = 'minicode_db', STORE = 'kv', dbPromise = null;
    function open() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(function (resolve, reject) {
        if (!window.indexedDB) { reject(new Error('no-idb')); return; }
        var req;
        try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
        req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('no-idb')); };
      });
      dbPromise.catch(function () { dbPromise = null; });
      return dbPromise;
    }
    function get(key) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
          req.onsuccess = function () { resolve(req.result); };
          req.onerror = function () { reject(req.error); };
        });
      });
    }
    function set(key, value) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE, 'readwrite');
          tx.objectStore(STORE).put(value, key);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = tx.onabort = function () { reject(tx.error || new Error('idb-write-failed')); };
        });
      });
    }
    return { get: get, set: set };
  })();

  // Minta browser agar data tidak dihapus otomatis saat ruang disk menipis.
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { }

  function normalizeCode(parsed) {
    parsed = parsed || {};
    return {
      html: typeof parsed.html === 'string' ? parsed.html : DEFAULT_CODE.html,
      css: typeof parsed.css === 'string' ? parsed.css : DEFAULT_CODE.css,
      javascript: typeof parsed.javascript === 'string' ? parsed.javascript : DEFAULT_CODE.javascript,
      files: Array.isArray(parsed.files) ? parsed.files.filter(function (f) {
        return f && typeof f.name === 'string';
      }) : []
    };
  }
  // Data lama di localStorage (sebelum pindah ke IndexedDB)
  function loadLegacyCode() {
    try {
      var raw = localStorage.getItem(STORAGE_CODE_KEY);
      return raw ? normalizeCode(JSON.parse(raw)) : null;
    } catch (e) { return null; }
  }
  function loadCodeAsync() {
    return CodeDB.get(STORAGE_CODE_KEY).then(function (saved) {
      if (saved) return normalizeCode(saved);
      var legacy = loadLegacyCode();
      if (legacy) { // migrasi otomatis dari localStorage -> IndexedDB
        return CodeDB.set(STORAGE_CODE_KEY, legacy).then(function () {
          try { localStorage.removeItem(STORAGE_CODE_KEY); } catch (e) { }
          return legacy;
        });
      }
      return normalizeCode(null);
    }).catch(function () {
      // IndexedDB tidak tersedia (mis. mode privat tertentu): pakai data lama / default
      return loadLegacyCode() || normalizeCode(null);
    });
  }
  function saveSettings() {
    try { localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings)); }
    catch (e) { toast('warning', 'Gagal menyimpan pengaturan.'); }
  }
  function handleSaveError(e, payload) {
    if (e && e.name === 'QuotaExceededError') {
      toast('warning', 'Penyimpanan penuh, auto-save gagal. Kode di editor tetap aman, gunakan Download.');
      return;
    }
    // IndexedDB tidak tersedia -> cadangan ke localStorage
    try { localStorage.setItem(STORAGE_CODE_KEY, JSON.stringify(payload)); }
    catch (e2) { toast('warning', 'Auto-save gagal.'); }
  }
  function saveCode() {
    if (!Editor.isReady()) return;
    try {
      var filesData = Object.keys(virtualFiles).map(function (id) {
        var vf = virtualFiles[id];
        return { name: vf.name, content: Editor.getValue(id) };
      });
      var payload = {
        html: Editor.getValue('html'),
        css: Editor.getValue('css'),
        javascript: Editor.getValue('javascript'),
        files: filesData
      };
      CodeDB.set(STORAGE_CODE_KEY, payload).catch(function (err) { handleSaveError(err, payload); });
    } catch (e) {
      if (e && e.name === 'QuotaExceededError') {
        toast('warning', 'Penyimpanan penuh — auto-save gagal, kode di editor tetap aman. Gunakan Download.');
      } else {
        toast('warning', 'Auto-save gagal.');
      }
    }
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    document.querySelectorAll('[data-theme-value]').forEach(function (el) {
      el.classList.toggle('selected', el.getAttribute('data-theme-value') === theme);
    });
    if (typeof Editor !== 'undefined' && Editor.isReady() && Editor.getEngineName() === 'monaco') {
      monaco.editor.setTheme(theme === 'dark' ? 'gh-dark' : 'gh-light');
    }
  }
  function applyTabSizeUI() {
    document.querySelectorAll('[data-tabsize-value]').forEach(function (el) {
      el.classList.toggle('selected', el.getAttribute('data-tabsize-value') === String(settings.tabSize));
    });
  }

  // ---------- Editor engine abstraction ----------
  // Satu antarmuka yang sama dipakai oleh seluruh aplikasi (tab, saveCode, preview, dsb),
  // apa pun engine di baliknya (Monaco di Laptop, CodeFlask di HP). Ini kuncinya:
  // localStorage, sistem tab, dan Live Preview tidak pernah tahu/peduli engine mana yang aktif.
  var monaco, monacoEditor; // hanya terisi kalau engine === 'monaco'
  var debouncedSave; // diisi setelah engine siap

  var Editor = (function () {
    var engine = null;         // 'monaco' | 'codeflask'
    var buffers = {};          // { id: { lang, content } } — sumber kebenaran konten, dipakai kedua engine
    var monacoModels = {};     // { id: monaco.editor.ITextModel }  (hanya dipakai kalau engine === 'monaco')
    var cf = null;             // instance CodeFlask (hanya dipakai kalau engine === 'codeflask')
    var activeId = null;
    var onChangeCb = function () { };

    var LANG_TO_CODEFLASK = {
      html: 'markup', css: 'css', javascript: 'javascript',
      typescript: 'javascript', json: 'javascript', markdown: 'markup',
      xml: 'markup', plaintext: 'markup'
    };

    function isReady() { return !!engine; }
    function getEngineName() { return engine; }

    function initMonaco(containerEl, monacoNs, editorInstance) {
      engine = 'monaco';
      monaco = monacoNs;
      monacoEditor = editorInstance;
    }

    function initCodeFlask(containerEl) {
      engine = 'codeflask';
      cf = new CodeFlask(containerEl, {
        language: 'markup',
        lineNumbers: true,
        defaultTheme: false, // biar warna ikut var(--bg)/var(--text) dari CSS kita, bukan tema bawaan
        handleTabs: true
      });
      cf.onUpdate(debounce(function (code) {
        if (!activeId || !buffers[activeId]) return;
        buffers[activeId].content = code;
        onChangeCb(activeId);
      }, 600));
    }

    // Mendaftarkan "buffer" baru (file tab). Dipanggil baik untuk html/css/js maupun file virtual.
    function registerBuffer(id, lang, content) {
      buffers[id] = { lang: lang, content: content || '' };
      if (engine === 'monaco') {
        var model = monaco.editor.createModel(content || '', lang);
        model.updateOptions({ tabSize: settings.tabSize });
        model.onDidChangeContent(debounce(function () {
          buffers[id].content = model.getValue();
          onChangeCb(id);
        }, 600));
        monacoModels[id] = model;
      }
      // Engine CodeFlask tidak butuh persiapan apa pun di sini — kontennya cukup
      // hidup di `buffers`, dan baru dituangkan ke textarea saat switchTo() dipanggil.
    }

    function disposeBuffer(id) {
      if (engine === 'monaco' && monacoModels[id]) {
        try { monacoModels[id].dispose(); } catch (e) { }
        delete monacoModels[id];
      }
      delete buffers[id];
      if (activeId === id) activeId = null;
    }

    function getValue(id) {
      if (engine === 'monaco' && monacoModels[id]) return monacoModels[id].getValue();
      return buffers[id] ? buffers[id].content : '';
    }

    function setValue(id, content) {
      if (!buffers[id]) return;
      buffers[id].content = content;
      if (engine === 'monaco' && monacoModels[id]) {
        monacoModels[id].setValue(content);
      } else if (engine === 'codeflask' && activeId === id && cf) {
        cf.updateCode(content);
      }
    }

    function setLanguage(id, lang) {
      if (!buffers[id]) return;
      buffers[id].lang = lang;
      if (engine === 'monaco' && monacoModels[id]) {
        monaco.editor.setModelLanguage(monacoModels[id], lang);
      } else if (engine === 'codeflask' && activeId === id && cf) {
        cf.updateLanguage(LANG_TO_CODEFLASK[lang] || 'markup');
      }
    }

    // Berpindah tab aktif. Untuk CodeFlask, konten tab lama disimpan dulu ke `buffers`
    // (karena CodeFlask cuma punya satu textarea fisik), baru konten tab baru dituangkan.
    function switchTo(id) {
      if (!buffers[id]) return;
      if (engine === 'codeflask' && cf && activeId && buffers[activeId]) {
        buffers[activeId].content = cf.getCode();
      }
      activeId = id;
      if (engine === 'monaco' && monacoModels[id]) {
        monacoEditor.setModel(monacoModels[id]);
      } else if (engine === 'codeflask' && cf) {
        cf.updateLanguage(LANG_TO_CODEFLASK[buffers[id].lang] || 'markup');
        cf.updateCode(buffers[id].content);
      }
    }

    function focus() {
      if (engine === 'monaco' && monacoEditor) monacoEditor.focus();
      // CodeFlask: textarea sudah otomatis fokus lewat interaksi user (tap), tidak perlu dipaksa.
    }

    function updateTabSize(size) {
      if (engine !== 'monaco') return; // penyesuaian tabSize khusus dipakai Monaco
      Object.keys(monacoModels).forEach(function (id) {
        monacoModels[id].updateOptions({ tabSize: size });
      });
    }

    function onChange(cb) { onChangeCb = cb; }

    return {
      isReady: isReady, getEngineName: getEngineName,
      initMonaco: initMonaco, initCodeFlask: initCodeFlask,
      registerBuffer: registerBuffer, disposeBuffer: disposeBuffer,
      getValue: getValue, setValue: setValue, setLanguage: setLanguage,
      switchTo: switchTo, focus: focus, updateTabSize: updateTabSize, onChange: onChange
    };
  })();

  var activeLang = 'html';

  // ---------- Virtual File System ----------
  // virtualFiles: { [id]: { id, name, lang } }
  // "id" adalah data-id unik tiap tab; "name" adalah nama file yang bisa diganti user.
  // Konten sesungguhnya hidup di dalam Editor (buffers), bukan di sini.
  var virtualFiles = {};
  var untitledCounter = 0;

  var EXT_TO_LANG = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', json: 'json',
    css: 'css', scss: 'css', less: 'css',
    html: 'html', htm: 'html',
    md: 'markdown', xml: 'xml', svg: 'xml',
    txt: 'plaintext'
  };
  var EXT_TO_MIME = {
    js: 'application/javascript', mjs: 'application/javascript', cjs: 'application/javascript', jsx: 'application/javascript',
    ts: 'application/javascript', json: 'application/json',
    css: 'text/css', scss: 'text/css', less: 'text/css',
    html: 'text/html', htm: 'text/html',
    svg: 'image/svg+xml', xml: 'application/xml',
    md: 'text/markdown', txt: 'text/plain'
  };
  function extOf(name) { return (name.split('.').pop() || '').toLowerCase(); }
  function langForFile(name) { return EXT_TO_LANG[extOf(name)] || 'plaintext'; }
  function mimeForFile(name) { return EXT_TO_MIME[extOf(name)] || 'text/plain'; }

  // Encode string ke base64 dengan aman untuk karakter unicode (emoji, dsb).
  function toBase64Utf8(str) {
    var bytes = new TextEncoder().encode(str);
    var binary = '';
    for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  function isFileNameTaken(name, excludeId) {
    var lower = name.toLowerCase();
    return Object.keys(virtualFiles).some(function (id) {
      return id !== excludeId && virtualFiles[id].name.toLowerCase() === lower;
    });
  }

  // Membuat file virtual baru: buffer di Editor (Monaco/CodeFlask, sesuai engine aktif) + entri di virtualFiles.
  function createVirtualFile(name, content) {
    var id = 'file-' + Date.now() + '-' + (++untitledCounter);
    var lang = langForFile(name);
    Editor.registerBuffer(id, lang, content || '');
    virtualFiles[id] = { id: id, name: name, lang: lang };
    return virtualFiles[id];
  }

  function renderTabButton(vf) {
    var btn = document.createElement('button');
    btn.className = 'code-tab';
    btn.setAttribute('data-id', vf.id);
    var label = document.createElement('span');
    label.className = 'tab-label';
    label.textContent = vf.name;
    var close = document.createElement('i');
    close.className = 'fa-solid fa-xmark tab-close';
    close.title = 'Hapus file';
    btn.appendChild(label);
    btn.appendChild(close);
    return btn;
  }

  function activateTab(btn) {
    if (!btn || !Editor.isReady()) return;
    document.querySelectorAll('.code-tab').forEach(function (t) { t.classList.toggle('active', t === btn); });
    var lang = btn.getAttribute('data-lang');
    var id = lang || btn.getAttribute('data-id');
    if (lang) activeLang = lang;
    Editor.switchTo(id);
    Editor.focus();
  }

  function addNewFileTab() {
    if (!Editor.isReady()) return;
    var name;
    do {
      untitledCounter++;
      name = 'untitled' + untitledCounter + '.js';
    } while (isFileNameTaken(name));
    untitledCounter--; // dikembalikan karena createVirtualFile akan increment lagi utk id
    var vf = createVirtualFile(name, '');
    var btn = renderTabButton(vf);
    document.getElementById('addTabBtn').insertAdjacentElement('beforebegin', btn);
    activateTab(btn);
    if (debouncedSave) debouncedSave();
    startRenameTab(btn);
  }

  function removeVirtualTab(id) {
    var vf = virtualFiles[id];
    if (!vf) return;
    var btn = document.querySelector('.code-tab[data-id="' + id + '"]');
    var wasActive = btn && btn.classList.contains('active');
    Editor.disposeBuffer(id);
    delete virtualFiles[id];
    if (btn) btn.remove();
    if (wasActive) {
      var fallback = document.querySelector('.code-tab[data-lang="html"]');
      activateTab(fallback);
    }
    if (debouncedSave) debouncedSave();
    if (autoRunEnabled) runPreview();
  }

  // Ganti label tab jadi <input> saat double-click; simpan saat Enter / blur.
  function startRenameTab(btn) {
    var vf = virtualFiles[btn.getAttribute('data-id')];
    if (!vf || btn.getAttribute('data-editing') === '1') return;
    var label = btn.querySelector('.tab-label');
    if (!label) return;
    btn.setAttribute('data-editing', '1');
    var oldName = vf.name;

    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'tab-rename-input';
    input.value = oldName;
    label.replaceWith(input);
    input.focus();
    input.select();

    var committed = false;
    function commit() {
      if (committed) return;
      committed = true;
      var newName = input.value.trim();
      if (!newName) newName = oldName;
      if (newName !== oldName && isFileNameTaken(newName, vf.id)) {
        toast('warning', 'Nama file "' + newName + '" sudah dipakai.');
        newName = oldName;
      }
      if (newName !== oldName) {
        vf.name = newName;
        var newLang = langForFile(newName);
        if (newLang !== vf.lang) {
          vf.lang = newLang;
          Editor.setLanguage(vf.id, newLang);
        }
        if (debouncedSave) debouncedSave();
        if (autoRunEnabled) runPreview();
      }
      var newLabel = document.createElement('span');
      newLabel.className = 'tab-label';
      newLabel.textContent = vf.name;
      input.replaceWith(newLabel);
      btn.removeAttribute('data-editing');
    }
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); input.value = oldName; input.blur(); }
    });
    input.addEventListener('blur', commit);
    input.addEventListener('click', function (ev) { ev.stopPropagation(); });
    input.addEventListener('dblclick', function (ev) { ev.stopPropagation(); });
  }

  // ---------- Intersepsi Live Preview: mengganti src/href yang menunjuk ke file virtual ----------
  // Contoh: tag script dgn src="/tailwind.config.js" di tab HTML akan otomatis
  // diarahkan ke isi tab "tailwind.config.js" via data: URI (tanpa perlu server sungguhan).
  function normalizeFileRef(url) {
    var clean = url.split('#')[0].split('?')[0];
    clean = clean.replace(/^(\.\/|\/)+/, '');
    return clean.toLowerCase();
  }
  function injectVirtualFiles(html) {
    var ids = Object.keys(virtualFiles);
    if (!ids.length) return html;
    var lookup = {};
    ids.forEach(function (id) {
      var vf = virtualFiles[id];
      lookup[vf.name.toLowerCase()] = vf;
    });
    return html.replace(/\b(src|href)\s*=\s*(["'])(.*?)\2/gi, function (whole, attr, quote, url) {
      if (/^(https?:|data:|\/\/|#)/i.test(url)) return whole; // biarkan URL eksternal/absolut apa adanya
      var vf = lookup[normalizeFileRef(url)];
      if (!vf) return whole;
      var content = Editor.getValue(vf.id);
      var dataUri = 'data:' + mimeForFile(vf.name) + ';charset=utf-8;base64,' + toBase64Utf8(content);
      return attr + '=' + quote + dataUri + quote;
    });
  }

  // Dipanggil setelah engine (Monaco ATAU CodeFlask) siap dan buffer html/css/javascript terdaftar.
  // Ini titik pertemuan kedua engine: restore file virtual, jalankan preview pertama, dst.
  function afterEngineReady() {
    debouncedSave = debounce(saveCode, 1000);
    Editor.onChange(function () {
      if (autoRunEnabled) runPreview();
      if (debouncedSave) debouncedSave();
    });

    // Restore tab file virtual yang tersimpan sebelumnya (localStorage)
    (codeState.files || []).forEach(function (f) {
      if (!f || typeof f.name !== 'string') return;
      var vf = createVirtualFile(f.name, typeof f.content === 'string' ? f.content : '');
      var btn = renderTabButton(vf);
      document.getElementById('addTabBtn').insertAdjacentElement('beforebegin', btn);
    });

    runPreview();
    applyTabSizeUI();
  }

  function initDesktopEngine() {
    window.MonacoEnvironment = {
      getWorkerUrl: function () {
        return 'data:text/javascript;charset=utf-8,' + encodeURIComponent(
          "self.MonacoEnvironment={baseUrl:'" + MONACO_BASE + "/'};" +
          "importScripts('" + MONACO_BASE + "/vs/base/worker/workerMain.js');"
        );
      }
    };

    require.config({ paths: { vs: MONACO_BASE + '/vs' } });
    require(['vs/editor/editor.main'], function () {
      var monacoNs = window.monaco;

      monacoNs.editor.defineTheme('gh-dark', {
        base: 'vs-dark', inherit: true, rules: [],
        colors: { 'editor.background': '#0f141b' }
      });
      monacoNs.editor.defineTheme('gh-light', {
        base: 'vs', inherit: true, rules: [],
        colors: { 'editor.background': '#ffffff' }
      });

      var editorInstance = monacoNs.editor.create(document.getElementById('editorContainer'), {
        theme: settings.theme === 'dark' ? 'gh-dark' : 'gh-light',
        automaticLayout: true,
        fontSize: 13,
        minimap: { enabled: false },
        tabSize: settings.tabSize,
        scrollBeyondLastLine: false,
        wordWrap: 'on'
      });

      Editor.initMonaco(document.getElementById('editorContainer'), monacoNs, editorInstance);
      Editor.registerBuffer('html', 'html', codeState.html);
      Editor.registerBuffer('css', 'css', codeState.css);
      Editor.registerBuffer('javascript', 'javascript', codeState.javascript);
      Editor.switchTo('html');

      try {
        var em = window.emmetMonaco || window;
        if (em.emmetHTML) em.emmetHTML(monacoNs, ['html']);
        if (em.emmetCSS) em.emmetCSS(monacoNs, ['css']);
      } catch (e) { /* emmet is a progressive enhancement; ignore failures */ }

      afterEngineReady();
    });
  }

  function initMobileEngine() {
    // CodeFlask: satu textarea fisik, kontennya ditukar (bukan multi-model spt Monaco).
    // Lihat Editor.switchTo — ia yang menyimpan/menuangkan konten saat pindah tab.
    Editor.initCodeFlask(document.getElementById('editorContainer'));
    Editor.registerBuffer('html', 'html', codeState.html);
    Editor.registerBuffer('css', 'css', codeState.css);
    Editor.registerBuffer('javascript', 'javascript', codeState.javascript);
    Editor.switchTo('html');
    afterEngineReady();
  }

  loadCodeAsync().then(function (state) {
    codeState = state;
    if (IS_MOBILE) {
      initMobileEngine();
    } else {
      initDesktopEngine();
    }
  });

  // ---------- tabs ----------
  document.getElementById('addTabBtn').addEventListener('click', function () {
    addNewFileTab();
  });
  document.getElementById('tabs').addEventListener('click', function (e) {
    if (e.target.closest('#addTabBtn')) return; // sudah ditangani listener di atas
    var closeBtn = e.target.closest('.tab-close');
    if (closeBtn) {
      e.stopPropagation();
      var tabBtn = closeBtn.closest('.code-tab[data-id]');
      if (tabBtn) removeVirtualTab(tabBtn.getAttribute('data-id'));
      return;
    }
    var btn = e.target.closest('.code-tab[data-lang], .code-tab[data-id]');
    if (!btn || !Editor.isReady() || btn.getAttribute('data-editing') === '1') return;
    activateTab(btn);
  });
  document.getElementById('tabs').addEventListener('dblclick', function (e) {
    var btn = e.target.closest('.code-tab[data-id]');
    if (!btn) return;
    startRenameTab(btn);
  });

  // ---------- preview ----------
  function buildPreviewDoc() {
    var html = Editor.getValue('html');
    var css = Editor.getValue('css');
    var js = Editor.getValue('javascript');
    html = injectVirtualFiles(html);
    var jsSafe = js.replace(/<\/script>/gi, '<\\/script>');
    var consoleShim =
      '(function(){' +
      'var S=function(t,a){try{var m=Array.prototype.slice.call(a).map(function(x){' +
      'if(typeof x==="object"){try{return JSON.stringify(x)}catch(e){return String(x)}}return String(x)}).join(" ");' +
      'parent.postMessage({__console_log:m,__console_type:t},"*")}catch(e){}};' +
      'var oL=console.log,oE=console.error,oW=console.warn,oI=console.info;' +
      'console.log=function(){oL.apply(console,arguments);S("log",arguments)};' +
      'console.error=function(){oE.apply(console,arguments);S("error",arguments)};' +
      'console.warn=function(){oW.apply(console,arguments);S("warn",arguments)};' +
      'console.info=function(){oI.apply(console,arguments);S("info",arguments)};' +
      'window.onerror=function(msg,u,l){var t="Uncaught: "+msg+" (Line "+l+")";S("error",[t]);try{parent.postMessage({__preview_error:t},"*")}catch(e){}};' +
      '})();';
    return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<style>*{box-sizing:border-box;}html,body{margin:0;}' + css + '</style>' +
      '<script>' + consoleShim + '<\/script></head>' +
      '<body>' + html +
      '<script>' +
      jsSafe +
      '\n<\/script>' +
      '</body></html>';
  }
  function runPreview() {
    document.getElementById('errorBadge').classList.add('hidden');
    document.getElementById('previewFrame').srcdoc = buildPreviewDoc();
  }
  var consoleCount = 0;
  window.addEventListener('message', function (ev) {
    if (ev.data && ev.data.__preview_error) {
      var badge = document.getElementById('errorBadge');
      badge.classList.remove('hidden');
      badge.title = ev.data.__preview_error;
    }
    if (ev.data && ev.data.__console_log) {
      addConsoleMessage(ev.data.__console_type || 'log', ev.data.__console_log);
    }
  });

  // ---------- console drawer ----------
  function escapeHTML(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }
  function addConsoleMessage(type, content) {
    var out = document.getElementById('consoleOutput');
    var badge = document.getElementById('consoleBadge');
    if (!out || !badge) return;
    consoleCount++;
    badge.textContent = consoleCount;
    badge.classList.remove('hidden');
    var entry = document.createElement('div');
    entry.className = 'console-entry console-' + type;
    var icons = { log: 'fa-chevron-right', error: 'fa-circle-xmark', warn: 'fa-triangle-exclamation', info: 'fa-circle-info' };
    entry.innerHTML = '<i class="fa-solid ' + (icons[type] || icons.log) + '"></i><span>' + escapeHTML(content) + '</span>';
    out.appendChild(entry);
    out.scrollTop = out.scrollHeight;
  }
  function toggleConsole() {
    var drawer = document.getElementById('consoleDrawer');
    if (drawer) drawer.classList.toggle('hidden');
  }
  function clearConsoleLog() {
    var out = document.getElementById('consoleOutput');
    if (out) out.innerHTML = '<div style="color:#6b7280;font-style:italic;font-size:11px;">Console dibersihkan.</div>';
    consoleCount = 0;
    var badge = document.getElementById('consoleBadge');
    if (badge) { badge.textContent = '0'; badge.classList.add('hidden'); }
  }

  // ---------- quick keys (mobile) ----------
  function insertSymbol(symbol, offsetPos) {
    if (!IS_MOBILE || !Editor.isReady() || Editor.getEngineName() !== 'codeflask') return;
    var ta = document.querySelector('#editorContainer .codeflask__textarea');
    if (!ta) return;
    offsetPos = offsetPos || 0;
    var start = ta.selectionStart, end = ta.selectionEnd, val = ta.value;
    var newVal = val.substring(0, start) + symbol + val.substring(end);
    var activeId = activeLang;
    Editor.setValue(activeId, newVal);
    var newPos = start + symbol.length + offsetPos;
    setTimeout(function () { ta.focus(); ta.setSelectionRange(newPos, newPos); }, 10);
  }

  // ---------- floating capsule navbar (collapsed <-> expanded, drag, actions) ----------
  var $navCapsule = $('#navCapsule');
  var $navPanel = $('#navPanel');
  var $mainNav = $('#mainNav');
  var $downloadSubmenu = $('#downloadSubmenu');
  var $downloadChevron = $('#downloadChevron');
  var panelOpen = false;

  function closeNavPanel() {
    if (!panelOpen) return;
    panelOpen = false;
    $navPanel.stop(true, true).slideUp(150);
    $('#navToggleBtn i').removeClass('fa-xmark').addClass('fa-bars');
    $downloadSubmenu.stop(true, true).slideUp(120);
    $downloadChevron.removeClass('open');
  }
  $('#navToggleBtn').on('click', function (e) {
    e.stopPropagation();
    panelOpen = !panelOpen;
    $navPanel.stop(true, true).slideToggle(160);
    $(this).find('i').toggleClass('fa-bars fa-xmark');
    if (!panelOpen) { $downloadSubmenu.stop(true, true).slideUp(120); $downloadChevron.removeClass('open'); }
  });
  // close the menu when clicking anywhere outside the navbar
  $(document).on('click', function (e) {
    if (!$(e.target).closest('#mainNav').length) closeNavPanel();
  });

  // Upload
  document.getElementById('fileInput').addEventListener('change', function (e) {
    handleFiles(e.target.files);
    e.target.value = '';
    closeNavPanel();
  });

  // Auto-run toggle
  $('#menuAutoRun').on('click', function () {
    autoRunEnabled = !autoRunEnabled;
    $(this).toggleClass('nav-row-active', autoRunEnabled);
    $('#autoRunIcon').toggleClass('fa-square-check', autoRunEnabled).toggleClass('fa-square', !autoRunEnabled);
    $('#autoRunState').toggleClass('on', autoRunEnabled).text(autoRunEnabled ? 'ON' : 'OFF');
    if (autoRunEnabled) runPreview();
  });

  // Run
  $('#menuRun').on('click', function () {
    runPreview();
    closeNavPanel();
  });

  // Save
  $('#menuSave').on('click', function () {
    saveCode();
    toast('success', 'Kode tersimpan.');
    closeNavPanel();
  });
  window.addEventListener('beforeunload', saveCode);

  // Download (nested slideToggle submenu)
  $('#menuDownload').on('click', function (e) {
    e.stopPropagation();
    $downloadSubmenu.stop(true, true).slideToggle(140);
    $downloadChevron.toggleClass('open');
  });
  $downloadSubmenu.on('click', 'button[data-file]', function () {
    var map = { html: ['index.html', 'html'], css: ['style.css', 'css'], js: ['script.js', 'javascript'] };
    var conf = map[$(this).data('file')];
    if (!conf || !Editor.isReady()) return;
    downloadFile(conf[0], Editor.getValue(conf[1]));
    closeNavPanel();
  });
  function downloadFile(filename, content) {
    var blob = new Blob([content], { type: 'text/plain' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }

  // Settings
  var settingsModal = document.getElementById('settingsModal');
  $('#menuSettings').on('click', function () {
    settingsModal.classList.remove('hidden');
    closeNavPanel();
  });
  document.getElementById('closeSettings').addEventListener('click', function () { settingsModal.classList.add('hidden'); });
  settingsModal.addEventListener('click', function (e) { if (e.target === settingsModal) settingsModal.classList.add('hidden'); });

  document.getElementById('themeOptions').addEventListener('click', function (e) {
    var pill = e.target.closest('[data-theme-value]');
    if (!pill) return;
    settings.theme = pill.getAttribute('data-theme-value');
    applyTheme(settings.theme);
    saveSettings();
  });
  document.getElementById('tabSizeOptions').addEventListener('click', function (e) {
    var pill = e.target.closest('[data-tabsize-value]');
    if (!pill) return;
    settings.tabSize = parseInt(pill.getAttribute('data-tabsize-value'), 10);
    applyTabSizeUI();
    Editor.updateTabSize(settings.tabSize);
    saveSettings();
  });

  // View mode: 'split' (Input & Output berdampingan) | 'input' (editor penuh) | 'output' (preview penuh)
  var viewMode = 'split';
  function setViewMode(mode) {
    viewMode = mode;
    $('#navInputBtn').toggleClass('active', mode === 'input');
    $('#navOutputBtn').toggleClass('active', mode === 'output');
    $('#menuMode').toggleClass('nav-row-active', mode === 'split');

    if (mode === 'split') {
      splitter.style.display = '';
      editorPanelEl.style.display = 'flex';
      previewPanelEl.style.display = 'flex';
      editorPanelEl.style.width = '50%'; editorPanelEl.style.height = '100%';
      previewPanelEl.style.width = '50%'; previewPanelEl.style.height = '100%';
    } else if (mode === 'input') {
      splitter.style.display = 'none';
      editorPanelEl.style.display = 'flex';
      editorPanelEl.style.width = '100%'; editorPanelEl.style.height = '100%';
      previewPanelEl.style.display = 'none';
    } else {
      splitter.style.display = 'none';
      previewPanelEl.style.display = 'flex';
      previewPanelEl.style.width = '100%'; previewPanelEl.style.height = '100%';
      editorPanelEl.style.display = 'none';
    }
    // preview tetap merender di latar belakang walau disembunyikan — display:none
    // tidak menghentikan eksekusi script iframe yang sudah dimuat
  }
  $('#navInputBtn').on('click', function () { setViewMode(viewMode === 'input' ? 'split' : 'input'); });
  $('#navOutputBtn').on('click', function () { setViewMode(viewMode === 'output' ? 'split' : 'output'); });
  $('#menuMode').on('click', function () { setViewMode('split'); closeNavPanel(); });

  // ---------- upload / drag&drop ----------
  var extToLang = { html: 'html', htm: 'html', css: 'css', js: 'javascript' };
  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList);
    if (!files.length) return;
    var loaded = 0;
    files.forEach(function (file) {
      var ext = file.name.split('.').pop().toLowerCase();
      var lang = extToLang[ext];
      if (!lang) { toast('warning', 'Tipe file tidak didukung: ' + file.name); return; }
      var reader = new FileReader();
      reader.onload = function () {
        if (Editor.isReady()) Editor.setValue(lang, reader.result);
        loaded++;
        if (files.length === 1) {
          var tabBtn = document.querySelector('.code-tab[data-lang="' + lang + '"]');
          if (tabBtn) tabBtn.click();
        }
        if (loaded === files.length) {
          toast('success', files.length + ' file dimuat.');
          runPreview();
          saveCode();
        }
      };
      reader.readAsText(file);
    });
  }
  var editorPanel = document.getElementById('editorPanel');
  var dropOverlay = document.getElementById('dropOverlay');
  var dragCounter = 0;
  editorPanel.addEventListener('dragenter', function (e) { e.preventDefault(); dragCounter++; dropOverlay.classList.remove('hidden'); });
  editorPanel.addEventListener('dragover', function (e) { e.preventDefault(); });
  editorPanel.addEventListener('dragleave', function (e) { e.preventDefault(); dragCounter--; if (dragCounter <= 0) { dragCounter = 0; dropOverlay.classList.add('hidden'); } });
  editorPanel.addEventListener('drop', function (e) {
    e.preventDefault(); dragCounter = 0; dropOverlay.classList.add('hidden');
    if (e.dataTransfer && e.dataTransfer.files) handleFiles(e.dataTransfer.files);
  });

  // ---------- splitter (resizable, mouse & touch) ----------
  var splitter = document.getElementById('splitter');
  var main = document.getElementById('main');
  var editorPanelEl = document.getElementById('editorPanel');
  var previewPanelEl = document.getElementById('previewPanel');
  var dragging = false;

  function isVertical() { return window.innerWidth < 768; }

  splitter.addEventListener('pointerdown', function (e) {
    dragging = true;
    splitter.classList.add('dragging');
    splitter.setPointerCapture(e.pointerId);
  });
  splitter.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    var rect = main.getBoundingClientRect();
    var pct;
    if (isVertical()) {
      pct = ((e.clientY - rect.top) / rect.height) * 100;
    } else {
      pct = ((e.clientX - rect.left) / rect.width) * 100;
    }
    pct = Math.min(80, Math.max(20, pct));
    editorPanelEl.style.width = isVertical() ? '100%' : pct + '%';
    editorPanelEl.style.height = isVertical() ? pct + '%' : '100%';
    previewPanelEl.style.width = isVertical() ? '100%' : (100 - pct) + '%';
    previewPanelEl.style.height = isVertical() ? (100 - pct) + '%' : '100%';
  });
  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    splitter.classList.remove('dragging');
    try { splitter.releasePointerCapture(e.pointerId); } catch (err) { }
  }
  splitter.addEventListener('pointerup', endDrag);
  splitter.addEventListener('pointercancel', endDrag);

  // ---------- drag the capsule navbar around the screen (jQuery, mouse + touch) ----------
  (function () {
    var dragActive = false, offsetX = 0, offsetY = 0;

    function point(e) {
      var oe = e.originalEvent || e;
      if (oe.touches && oe.touches.length) return { x: oe.touches[0].clientX, y: oe.touches[0].clientY };
      if (oe.changedTouches && oe.changedTouches.length) return { x: oe.changedTouches[0].clientX, y: oe.changedTouches[0].clientY };
      return { x: e.clientX, y: e.clientY };
    }

    $navCapsule.on('mousedown touchstart', function (e) {
      dragActive = true;
      $navCapsule.addClass('dragging');
      var rect = $mainNav[0].getBoundingClientRect();
      var p = point(e);
      offsetX = p.x - rect.left;
      offsetY = p.y - rect.top;
      $mainNav.css({ left: rect.left + 'px', top: rect.top + 'px', transform: 'none' });
      if (e.type === 'mousedown') e.preventDefault();
    });

    $(document).on('mousemove touchmove', function (e) {
      if (!dragActive) return;
      var p = point(e);
      var navW = $mainNav.outerWidth();
      var navH = $navCapsule.outerHeight();
      var x = Math.min(window.innerWidth - navW - 4, Math.max(4, p.x - offsetX));
      var y = Math.min(window.innerHeight - navH - 4, Math.max(4, p.y - offsetY));
      $mainNav.css({ left: x + 'px', top: y + 'px' });
    });

    $(document).on('mouseup touchend touchcancel', function () {
      if (!dragActive) return;
      dragActive = false;
      $navCapsule.removeClass('dragging');
    });

    // the 7 menu buttons, Input/Output toggles, and the hamburger must never start a drag
    $('#navToggleBtn, #navInputBtn, #navOutputBtn, #navPanel').on('mousedown touchstart', function (e) { e.stopPropagation(); });
  })();

})();
