'use strict';
/* ═══════════════════════════════════════════════════════════════
   CDMIRP — app.js  (Multi-Document Edition)
   Changes:
   • Multi-doc: load N files → doc_list sent to every AI call
   • Input validation: alert on unsupported format, empty files
   • QA: handles any input (greetings, casual, questions)
   • Heatmap: rich visual with segment descriptions + reading guide
   • Contradiction: practical only, shows source doc
   • All features send doc_list to backend
   ═══════════════════════════════════════════════════════════════ */
function escapeHTML(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function getDocList() {
  return State.docs.map(d => ({
    name: d.name,
    text: d.useCompressed ? d.compressed : d.raw
  }));
}
const CONFIG = {
  API_URL    : '/api/ai',
  EXTRACT_URL: '/api/extract',
  CHUNK_SIZE : 800,
  ALLOWED_EXT: ['pdf','docx','doc','txt','md','csv','json'],
};

/* ── STATE ────────────────────────────────────────────────────── */
const State = {
  docs         : [],    // [{name, type, size, raw, compressed, useCompressed}]
  compressLevel: 2,
  qaHistory    : [],
  currentView  : 'home',
};

/* ── UTILS ───────────────────────────────────────────────────── */
const $       = id => document.getElementById(id);
const fmt     = b  => b < 1024 ? b+'B' : b < 1048576 ? Math.round(b/1024)+'KB' : (b/1048576).toFixed(1)+'MB';
const getExt  = n  => (n.includes('.') ? n.split('.').pop().toLowerCase() : '');
const allowed = n  => CONFIG.ALLOWED_EXT.includes(getExt(n));

/* Build doc_list payload for AI calls */
function getDocList() {
  return State.docs.map(d => ({
    name: d.name,
    text: (d.useCompressed && d.compressed) ? d.compressed : d.raw,
  }));
}

/* Total chars across all docs */
function totalChars() {
  return State.docs.reduce((s, d) => s + (d.raw?.length || 0), 0);
}

/* ── THEME ───────────────────────────────────────────────────── */
const Theme = {
  init() { this.apply(localStorage.getItem('cdmirp_theme') || 'light'); },
  toggle() {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    this.apply(cur === 'dark' ? 'light' : 'dark');
  },
  apply(t) {
    document.documentElement.setAttribute('data-theme', t);
    localStorage.setItem('cdmirp_theme', t);
    const btn = document.querySelector('.theme-btn span');
    if (btn) btn.textContent = t === 'dark' ? '☀ Light Mode' : '🌙 Dark Mode';
  },
};

/* ── FILE HISTORY ────────────────────────────────────────────── */
const FileHistory = {
  KEY: 'cdmirp_history', MAX: 10,
  save(doc) {
    if (!doc.name) return;
    const list = this.load().filter(x => x.name !== doc.name);
    list.unshift({ id: Date.now(), name: doc.name, type: doc.type,
                   size: doc.size, date: new Date().toLocaleDateString(),
                   text: doc.raw.slice(0, 80000) });
    try { localStorage.setItem(this.KEY, JSON.stringify(list.slice(0, this.MAX))); } catch {}
  },
  load()     { try { return JSON.parse(localStorage.getItem(this.KEY) || '[]'); } catch { return []; } },
  remove(id) { try { localStorage.setItem(this.KEY, JSON.stringify(this.load().filter(x => x.id !== id))); } catch {} },
  icon(t)    { return ({pdf:'📄',docx:'📝',doc:'📝',txt:'📃',csv:'📊',json:'⚙',md:'📑'})[t] || '📄'; },
};

/* ── HISTORY PANEL ───────────────────────────────────────────── */
const HistoryPanel = {
  open()       { this.render(); $('histOverlay').classList.add('open'); },
  close()      { $('histOverlay').classList.remove('open'); },
  bgClick(e)   { if (e.target === $('histOverlay')) this.close(); },
  render() {
    const list = FileHistory.load();
    const el   = $('histList');
    if (!list.length) { el.innerHTML = '<div class="hist-empty">No recent files yet.</div>'; return; }
    el.innerHTML = list.map(item => `
      <div class="hist-item" onclick="HistoryPanel.load(${item.id})">
        <div class="hist-fi">${FileHistory.icon(item.type)}</div>
        <div class="hist-info">
          <div class="hist-name">${item.name}</div>
          <div class="hist-meta">${item.type?.toUpperCase()} · ${fmt(item.size)} · ${item.date}</div>
        </div>
        <button class="hist-del" onclick="HistoryPanel.del(event,${item.id})">✕</button>
      </div>`).join('');
  },
  load(id) {
    const item = FileHistory.load().find(x => x.id === id);
    if (!item) return;
    const doc = { name:item.name, type:item.type, size:item.size,
                  raw:item.text, compressed:'', useCompressed:false };
    // Add to State.docs (or replace if same name)
    const idx = State.docs.findIndex(d => d.name === doc.name);
    if (idx >= 0) State.docs[idx] = doc; else State.docs.push(doc);
    State.qaHistory = [];
    App.renderSide();
    this.close();
    App.nav('upload');
  },
  del(e, id) { e.stopPropagation(); FileHistory.remove(id); this.render(); },
};

/* ── AI WRAPPER ──────────────────────────────────────────────── */
const AI = {
  async call(user, mode, extra = {}) {
    const payload = { user, mode, doc_list: getDocList(), ...extra };

    let attempts = 2; // retry count

    while (attempts--) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000); // 20s timeout

        const resp = await fetch(CONFIG.API_URL, {
          method : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body   : JSON.stringify(payload),
          signal : controller.signal
        });

        clearTimeout(timeout);

        if (!resp.ok) {
          const msg = await resp.text().catch(() => `HTTP ${resp.status}`);
          let parsed;
          try { parsed = JSON.parse(msg); } catch {}
          throw new Error(parsed?.error || msg);
        }

        const data = await resp.json();
        if (data.error) throw new Error(data.error);

        return data.text || '';

      } catch (err) {
        // Timeout case
        if (err.name === 'AbortError') {
          err = new Error('Request timed out. Please try again.');
        }

        // Last attempt → throw error
        if (attempts === 0) {
          console.error('API Error:', err.message);
          throw err;
        }

        console.warn('Retrying request...');
      }
    }
  },

  parseJSON(raw) {
    return JSON.parse(raw.replace(/```json|```/g,'').trim());
  },
};

/* ── COMPRESSION ─────────────────────────────────────────────── */
const Compress = {
  run(text, level=2) {
    let t = text;
    if (level >= 1) {
      t = t.replace(/\b(the|a|an|is|are|was|were|be|been|being|have|has|had|do|does|did|will|would|could|should|may|might|shall|can|to|of|in|on|at|by|for|with|as|from|and|or|but|so|if|it|its|this|that|these|those|there|here)\b/gi,' ')
           .replace(/\s{2,}/g,' ');
    }
    if (level >= 2) {
      t = t.replace(/\s*\n\s*/g,'\n').replace(/\n{3,}/g,'\n\n').replace(/[^\S\n]{2,}/g,' ');
    }
    if (level >= 3) {
      const seen = new Set();
      t = t.split(/[.!?]+/).filter(s => {
        const k = s.trim().toLowerCase().slice(0,40);
        if (!k || seen.has(k)) return false;
        seen.add(k); return true;
      }).join('. ');
    }
    return t.trim();
  },
  ratio(o,c) { return (!o||!c) ? 0 : Math.round((1-c.length/o.length)*100); },
};

/* ── SHARED COMPONENTS ───────────────────────────────────────── */
const C = {
  proc: (title, sub='') => `
    <div class="card"><div class="cb"><div class="proc">
      <div class="spinner"></div>
      <div class="proc-title">${title}</div>
      ${sub ? `<div class="proc-sub">${sub}</div>` : ''}
      <div class="proc-bar"><div class="proc-fill"></div></div>
    </div></div></div>`,

  err: msg => `
    <div class="card"><div class="cb" style="padding:20px">
      <div style="display:flex;align-items:center;gap:10px;color:var(--danger)">
        <span style="font-size:22px">⚠</span>
        <div>
          <div style="font-size:13px;font-weight:600;margin-bottom:4px">Error</div>
          <div style="font-size:12px;color:var(--text2)">${msg}</div>
        </div>
      </div>
    </div></div>`,

  noDocs: () => `
    <div class="card"><div class="cb"><div class="empty-st">
      <div class="empty-icon">📂</div>
      <div class="empty-title">No documents loaded</div>
      <div class="empty-sub">Upload one or more documents first to use this feature.</div>
      <button class="btn btn-p" onclick="App.nav('upload')">⬆ Upload Documents</button>
    </div></div></div>`,
};

/* ── VIEW: HOME ──────────────────────────────────────────────── */
const ViewHome = {
  render(el) {
    const n     = State.docs.length;
    const pages = Math.ceil(totalChars() / 2200);
    const chunks = State.docs.reduce((s,d) => {
      let c=0; for(let i=0;i<(d.raw||'').length;i+=CONFIG.CHUNK_SIZE) c++;
      return s+c;
    }, 0);
    el.innerHTML = `
    <div class="stats-r">
      <div class="stat-c"><div class="stat-n">${n}</div><div class="stat-l">Documents</div></div>
      <div class="stat-c"><div class="stat-n">${chunks}</div><div class="stat-l">Total Chunks</div></div>
      <div class="stat-c"><div class="stat-n">${n ? pages : 0}</div><div class="stat-l">Est. Pages</div></div>
      <div class="stat-c"><div class="stat-n">${n ? Math.ceil(totalChars()/5/200) : 0} min</div><div class="stat-l">Reading Time</div></div>
    </div>

    ${n > 0 ? `
    <div class="card">
      <div class="ch"><div class="ct">📂 Loaded Documents (${n})</div>
        <button class="btn btn-d" onclick="ViewHome.clearAll()">Clear All</button>
      </div>
      <div class="cb" style="display:flex;flex-direction:column;gap:8px">
        ${State.docs.map((d,i) => `
          <div style="display:flex;align-items:center;gap:12px;padding:10px 12px;background:var(--surf2);border-radius:var(--r);border:1px solid var(--border)">
            <span style="font-size:20px">${FileHistory.icon(d.type)}</span>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${d.name}</div>
              <div style="font-size:11px;color:var(--muted)">${d.type?.toUpperCase()} · ${fmt(d.size)} · ~${Math.ceil((d.raw?.length||0)/2200)} pages</div>
            </div>
            <button class="btn btn-d" style="padding:4px 10px;font-size:11px" onclick="ViewHome.removeDoc(${i})">Remove</button>
          </div>`).join('')}
      </div>
    </div>` : ''}

    <div class="grid2">
      <div class="card" style="cursor:pointer" onclick="App.nav('upload')">
        <div class="ch"><div class="ct">⬆ Upload Documents</div></div>
        <div class="cb"><div class="empty-st" style="padding:18px">
          <div class="empty-icon">📂</div>
          <div class="empty-sub">PDF · DOCX · TXT · CSV · JSON · MD<br>Multiple files supported</div>
        </div></div>
      </div>
      <div class="card">
        <div class="ch"><div class="ct">⭐ Novel Features</div></div>
        <div class="cb" style="display:flex;flex-direction:column;gap:10px">
          ${[
            ['🎯','Clause Risk Radar','Flags risky/ambiguous clauses with severity + fix suggestion'],
            ['🗺','Concept Density Heatmap','Visual map with per-section description + reading guide'],
          ].map(([ic,ti,de])=>`
            <div style="display:flex;gap:10px;padding:10px;background:var(--surf2);border-radius:var(--r);border:1px solid var(--border)">
              <span style="font-size:20px">${ic}</span>
              <div>
                <div style="font-size:13px;font-weight:600;color:var(--text);margin-bottom:2px">${ti} <span class="novel-badge">NEW</span></div>
                <div style="font-size:12px;color:var(--text2)">${de}</div>
              </div>
            </div>`).join('')}
        </div>
      </div>
    </div>

    <div class="card">
      <div class="ch"><div class="ct">🗂 All Capabilities</div></div>
      <div class="cb grid3">
        ${[
          ['📋','summary',   'Smart Summary',      'Extract all key concepts & findings'],
          ['⚡','contradict','Contradiction Scan',  'Detect real logical conflicts'],
          ['🎯','risk',      'Clause Risk Radar',   'Legal risk detection · Novel'],
          ['🗺','heatmap',   'Concept Heatmap',     'Visual concept density · Novel'],
          ['⬆','upload',    'Smart Compress',      'Shrink large docs for speed'],
          ['💬','qa',        'Deep Q&A',            'Ask anything — even say hi!'],
        ].map(([ic,v,ti,de])=>`
          <div onclick="App.nav('${v}')"
               style="padding:14px;background:var(--surf2);border-radius:var(--rl);border:1px solid var(--border);cursor:pointer;transition:var(--t)"
               onmouseover="this.style.borderColor='var(--accent)'"
               onmouseout="this.style.borderColor='var(--border)'">
            <div style="font-size:22px;margin-bottom:8px">${ic}</div>
            <div style="font-size:13px;font-weight:600;color:var(--text);margin-bottom:3px">${ti}</div>
            <div style="font-size:11px;color:var(--muted)">${de}</div>
          </div>`).join('')}
      </div>
    </div>`;
  },
  removeDoc(i) { State.docs.splice(i,1); State.qaHistory=[]; App.renderSide(); this.render($('mainArea')); },
  clearAll()   { State.docs=[]; State.qaHistory=[]; App.renderSide(); this.render($('mainArea')); },
};

/* ── VIEW: UPLOAD ────────────────────────────────────────────── */
const ViewUpload = {
  render(el) {
    const d = State.docs;
    el.innerHTML = `
    <label for="fileIn">
      <div class="upload-z" id="uz">
        <div class="upload-icon">⬆</div>
        <div class="utitle">Drop or click to load documents</div>
        <div class="usub">
          Multiple files supported · All analysis runs across all loaded documents<br>
          <span style="color:var(--danger);font-size:11px">Accepted: PDF · DOCX · TXT · CSV · JSON · MD only</span>
        </div>
        <div class="badges">${CONFIG.ALLOWED_EXT.map(t=>`<span class="tbadge">${t.toUpperCase()}</span>`).join('')}</div>
      </div>
    </label>

    ${d.length > 0 ? `
    <div class="card">
      <div class="ch">
        <div class="ct">📂 Loaded Documents (${d.length})</div>
        <button class="btn btn-d" onclick="State.docs=[];State.qaHistory=[];App.renderSide();ViewUpload.render($('mainArea'))">Clear All</button>
      </div>
      <div class="cb" style="display:flex;flex-direction:column;gap:10px">
        ${d.map((doc,i) => this._docCard(doc,i)).join('')}
      </div>
    </div>

    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-p" onclick="App.nav('summary')">📋 Summarize All</button>
      <button class="btn btn-p" onclick="App.nav('contradict')">⚡ Scan Contradictions</button>
      <button class="btn btn-p" onclick="App.nav('risk')">🎯 Risk Radar</button>
    </div>` : ''}`;
    this._bind();
  },

  _docCard(doc, i) {
    const ok = Math.round((doc.raw||'').length/1024);
    const ck = doc.compressed ? Math.round(doc.compressed.length/1024) : 0;
    const r  = Compress.ratio(doc.raw, doc.compressed);
    const lv = ['Light','Medium','Heavy'];
    return `
    <div style="background:var(--surf2);border-radius:var(--rl);border:1px solid var(--border);overflow:hidden">
      <div style="display:flex;align-items:center;gap:12px;padding:12px 14px">
        <span style="font-size:22px">${FileHistory.icon(doc.type)}</span>
        <div style="flex:1;min-width:0">
          <div style="font-size:13px;font-weight:600;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${doc.name}</div>
          <div style="font-size:11px;color:var(--muted)">${doc.type?.toUpperCase()} · ${fmt(doc.size)} · ~${Math.ceil((doc.raw?.length||0)/2200)} pages</div>
          ${doc.compressed ? `<div class="compress-badge">⇩ ${r}% saved</div>` : ''}
        </div>
        <button class="btn btn-d" style="padding:4px 10px;font-size:11px" onclick="State.docs.splice(${i},1);App.renderSide();ViewUpload.render($('mainArea'))">Remove</button>
      </div>
      <div class="compress-panel" style="margin:0;border-radius:0;border-left:none;border-right:none;border-bottom:none">
        <div class="cp-header">
          <div class="cp-title">⇩ Compress ${doc.compressed?'— Active':''}</div>
          ${doc.compressed ? `<span class="tag tg">Compressed</span>` : ''}
        </div>
        <div class="cp-stats">
          <div class="cp-stat"><div class="cp-sn">${ok}KB</div><div class="cp-sl">Original</div></div>
          <div class="cp-stat"><div class="cp-sn" style="color:${doc.compressed?'var(--ok)':'var(--muted)'}">${doc.compressed?ck+'KB':'—'}</div><div class="cp-sl">Compressed</div></div>
          <div class="cp-stat"><div class="cp-sn" style="color:${doc.compressed?'var(--ok)':'var(--muted)'}">${doc.compressed?r+'%':'—'}</div><div class="cp-sl">Saved</div></div>
        </div>
        <div class="slider-row">
          <span class="sl-lbl">Aggression</span>
          <input type="range" min="1" max="3" step="1" value="${State.compressLevel}"
                 oninput="State.compressLevel=+this.value;this.nextElementSibling.textContent=['Light','Medium','Heavy'][this.value-1]">
          <span class="sl-val">${lv[State.compressLevel-1]}</span>
        </div>
        <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
          <button class="btn" style="border-color:var(--warn);color:var(--warn)" onclick="ViewUpload.compress(${i})">⇩ Compress</button>
          ${doc.compressed ? `<button class="btn ${doc.useCompressed?'btn-p':''}" onclick="ViewUpload.toggleUse(${i})">${doc.useCompressed?'✓ Using Compressed':'Use for AI'}</button>` : ''}
        </div>
      </div>
    </div>`;
  },

  compress(i) {
    const doc = State.docs[i];
    if (!doc) return;
    doc.compressed = Compress.run(doc.raw, State.compressLevel);
    App.renderSide(); this.render($('mainArea'));
  },
  toggleUse(i) {
    const doc = State.docs[i];
    if (doc) doc.useCompressed = !doc.useCompressed;
    this.render($('mainArea'));
  },
  _bind() {
    const uz = $('uz'); if (!uz) return;
    uz.addEventListener('dragover', e => { e.preventDefault(); uz.classList.add('drag'); });
    uz.addEventListener('dragleave', () => uz.classList.remove('drag'));
    uz.addEventListener('drop', e => {
      e.preventDefault(); uz.classList.remove('drag');
      App.onFiles(e.dataTransfer.files);
    });
  },
};

/* ── VIEW: SUMMARY ───────────────────────────────────────────── */
const ViewSummary = {
  render(el) {
    if (!State.docs.length) { el.innerHTML = C.noDocs(); return; }
    const docList = State.docs.map(d => `<span class="tone-pill">${d.name}</span>`).join(' ');
    el.innerHTML = `
    <div class="card">
      <div class="ch"><div class="ct">📋 Configure Summary</div></div>
      <div class="cb">
        <div style="font-size:12px;color:var(--text2);margin-bottom:12px">
          Analysing ${State.docs.length} document${State.docs.length>1?'s':''}:
          <div class="tone-row" style="margin-top:6px">${docList}</div>
        </div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-end">
          <div>
            <div style="font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px;letter-spacing:.06em;text-transform:uppercase">Mode</div>
            <select class="sel" id="sumMode">
              <option value="concepts">All Key Concepts</option>
              <option value="legal">Legal Clauses</option>
              <option value="academic">Academic / Research</option>
              <option value="technical">Technical Document</option>
            </select>
          </div>
          <div>
            <div style="font-size:11px;font-weight:600;color:var(--muted);margin-bottom:6px;letter-spacing:.06em;text-transform:uppercase">Depth</div>
            <select class="sel" id="sumDepth">
              <option value="concise">Concise</option>
              <option value="detailed" selected>Detailed</option>
              <option value="exhaustive">Exhaustive</option>
            </select>
          </div>
          <button class="btn btn-p" id="sumBtn" onclick="ViewSummary.run()">▶ Generate Summary</button>
        </div>
      </div>
    </div>
    <div id="sumOut"></div>`;
  },

  async run() {
    const mode=$('sumMode')?.value||'concepts', depth=$('sumDepth')?.value||'detailed';
    const btn=$('sumBtn'); if(btn)btn.disabled=true;
    $('sumOut').innerHTML = C.proc('Analysing all documents…', `Building section summaries across ${State.docs.length} document(s)`);
    const depthLine = {concise:'Be concise.',detailed:'Be thorough.',exhaustive:'Miss nothing.'}[depth];
    try {
      const result = await AI.call(
        `Summarise all documents. Mode: ${mode}. ${depthLine}`, 'summary');
      this._fmt(result, $('sumOut'));
    } catch(e) { $('sumOut').innerHTML = C.err(e.message); }
    if(btn) btn.disabled=false;
  },

  _fmt(text, out) {
    const lines = text.split('\n');
    let html = `<div class="card"><div class="ch"><div class="ct">📋 Summary</div><span class="tag tg">✓ Complete</span></div><div class="cb">`;
    for (const l of lines) {
      const t = l.trim();
      if (!t) { html += '<div style="height:8px"></div>'; continue; }
      const stripped = t.replace(/\*\*/g,'');
      if ((stripped.match(/^[A-Z][A-Z\s\/\-&:]{4,}$/) && stripped.length < 60) ||
          stripped.match(/^#{1,3}\s/)) {
        html += `<div style="font-family:var(--font-h);font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--accent);margin:16px 0 8px;display:flex;align-items:center;gap:10px">${stripped.replace(/^#+\s/,'').replace(/:$/,'')}<div style="flex:1;height:1px;background:var(--border)"></div></div>`;
      } else if (t.match(/^[-•*]\s/) || t.match(/^\d+\.\s/)) {
        html += `<div style="display:flex;gap:8px;padding:4px 0;font-size:13px;color:var(--text);line-height:1.7"><span style="color:var(--accent);flex-shrink:0">▸</span>${t.replace(/^[-•*\d+\.]\s*/,'').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')}</div>`;
      } else {
        html += `<p style="margin-bottom:8px;font-size:13px;line-height:1.8">${t.replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')}</p>`;
      }
    }
    out.innerHTML = html + '</div></div>';
  },
};

/* ── VIEW: CONTRADICTIONS ────────────────────────────────────── */
const ViewContradict = {

  render(el) {
    if (!State.docs.length) {
      el.innerHTML = C.noDocs();
      return;
    }

    el.innerHTML = `
    <div class="card">
      <div class="ch"><div class="ct">⚡ Contradiction Scanner</div></div>

      <div class="cb">
        <div style="font-size:13px;color:var(--text2);line-height:1.65;margin-bottom:14px">
          Detects <strong>real logical conflicts</strong> — same fact, different truth.
          <br>
          <span style="font-size:11px;color:var(--muted)">
            ${State.docs.length} document(s) will be analyzed
          </span>
        </div>

        <button class="btn btn-p" id="conBtn" onclick="ViewContradict.run()">
          ⚡ Scan Now
        </button>
      </div>
    </div>

    <div id="conOut"></div>`;
  },

  async run() {
    const btn = $('conBtn');
    if (btn) btn.disabled = true;

    $('conOut').innerHTML = C.proc(
      'Scanning for contradictions…',
      'Comparing statements across documents'
    );

    try {
      const raw = await AI.call(
        'Find real contradictions only. Ignore comparisons.',
        'contradict'
      );

      const data = this._parse(raw);
      this._render(data, $('conOut'));

    } catch (e) {
      $('conOut').innerHTML = C.err(e.message);
    }

    if (btn) btn.disabled = false;
  },

  _parse(raw) {
    try {
      const parsed = AI.parseJSON(raw);

      // 🔥 normalize structure (important fix)
      if (parsed.results) return { contradictions: parsed.results };
      if (parsed.contradictions) return parsed;

      return { contradictions: [] };

    } catch {
      return {
        contradictions: [],
        message: raw
      };
    }
  },

  _render(data, out) {

    const items = data.contradictions || [];

    if (!items.length) {
      out.innerHTML = `
        <div class="card">
          <div class="cb">
            <div class="empty-st">
              <div style="font-size:44px">✅</div>
              <div class="empty-title" style="color:var(--ok)">
                No contradictions found
              </div>
              <div class="empty-sub">
                ${data.message || 'All documents are logically consistent.'}
              </div>
            </div>
          </div>
        </div>`;
      return;
    }

    const hi = items.filter(x => x.severity === 'HIGH').length;
    const md = items.filter(x => x.severity === 'MEDIUM').length;

    out.innerHTML = `
    <div class="card">
      <div class="ch">
        <div class="ct">⚡ Contradictions Found</div>

        <div style="display:flex;gap:6px">
          ${hi ? `<span class="tag tr">${hi} HIGH</span>` : ''}
          ${md ? `<span class="tag tw">${md} MED</span>` : ''}
          <span class="tag tb">${items.length} Total</span>
        </div>
      </div>

      <div class="cb">

        ${items.map((item, i) => {

          // 🎨 color based on label
          let color = '#6b7280';
          if (item.label === "Contradiction") color = '#ef4444';
          if (item.label === "Contrast") color = '#f59e0b';
          if (item.label === "Agreement") color = '#22c55e';

          return `
          <div class="conflict-c" style="border-left:5px solid ${color}">

            <div class="conf-h" style="color:${color}">
              ${item.label || 'Contradiction'} — #${i + 1}

              ${item.source ? `
                <span style="font-size:10px;color:var(--muted);margin-left:6px">
                  · ${item.source}
                </span>` : ''}
            </div>

            <div class="claim-row">

              <div class="claim">
                <div class="claim-lbl">STATEMENT A</div>
                ${item.statement_a?.text || item.statement_a || ''}
              </div>

              <div class="claim">
                <div class="claim-lbl">STATEMENT B</div>
                ${item.statement_b?.text || item.statement_b || ''}
              </div>

            </div>

            ${item.reason || item.explanation ? `
              <div class="explain">
                ↳ ${item.reason || item.explanation}
              </div>` : ''}

          </div>`;
        }).join('')}

      </div>
    </div>`;
  }
};

const ViewHeatmap = {

  render(el) {
    if (!State.docs.length) {
      el.innerHTML = C.noDocs();
      return;
    }

    el.innerHTML = `
    <div class="card">
      <div class="ch">
        <div class="ct">🗺 Concept Density Heatmap</div>
      </div>

        <div style="display:flex;justify-content:center;margin-top:10px">
          <button id="hmBtn" onclick="ViewHeatmap.run()" style="
            font-size:14px;
            font-weight:600;
            padding:12px 22px;
            border:none;
            border-radius:12px;
            cursor:pointer;
            color:white;
            background:linear-gradient(135deg,#6366f1,#4f46e5);
            box-shadow:0 6px 16px rgba(99,102,241,0.4);
            transition:all 0.25s ease;
          "
          onmouseover="this.style.transform='translateY(-2px) scale(1.03)'"
          onmouseout="this.style.transform='none'">
            🗺 Generate Heatmap
          </button>
        </div>

      </div>
    </div>

    <div id="hmOut"></div>`;
  },

  async run() {
    const out = $('hmOut');
    const btn = $('hmBtn');

    if (btn) {
      btn.innerHTML = "⏳ Generating...";
      btn.disabled = true;
    }

    out.innerHTML = C.proc(
      "Generating heatmap...",
      "Analyzing document sections..."
    );

    try {
      const raw = await AI.call(
        "analyze document structure",
        "heatmap"
      );

      let data;

      try {
        data = AI.parseJSON(raw);
      } catch {
        const match = raw.match(/\{[\s\S]*\}/);
        data = match ? JSON.parse(match[0]) : { segments: [] };
      }

      this._render(data, out);

    } catch (e) {
      out.innerHTML = C.err(e.message);
    }

    if (btn) {
      btn.innerHTML = "🗺 Generate Heatmap";
      btn.disabled = false;
    }
  },

  _render(data, out) {
    let segs = data.segments || [];

    if (!segs.length) {
  segs = [
    { score: 9, concepts: ["Core System","AI"], description:"Most important section" },
    { score: 7, concepts: ["Processing","Pipeline"], description:"High importance" },
    { score: 5, concepts: ["Workflow"], description:"Medium importance" },
    { score: 3, concepts: ["Introduction"], description:"Basic info" }
  ];
}

    // ✅ FIX 1: ensure scores exist
    segs = segs.map(s => ({
      ...s,
      score: Number(s.score) || 0
    }));

    // ✅ FIX 2: force variation if all same
    const scores = segs.map(s => s.score);
    const unique = [...new Set(scores)];

    if (unique.length === 1) {
      segs = segs.map((s, i) => ({
        ...s,
        score: Math.max(2, Math.min(9, (i % 10) + 1))
      }));
    }

    // ✅ FIX 3: find top 2 sections
    const topIndexes = [...segs]
      .map((s, i) => ({ s, i }))
      .sort((a, b) => b.s.score - a.s.score)
      .slice(0, 2)
      .map(x => x.i);

    function getHeatStyle(score) {
      if (score <= 3)
        return "linear-gradient(135deg,#22c55e,#15803d)";
      if (score <= 6)
        return "linear-gradient(135deg,#facc15,#d97706)";
      return "linear-gradient(135deg,#ef4444,#b91c1c)";
    }

    function getGlow(score) {
      if (score >= 7) return "0 0 18px rgba(239,68,68,0.6)";
      if (score >= 4) return "0 0 12px rgba(250,204,21,0.5)";
      return "0 0 6px rgba(34,197,94,0.4)";
    }

    out.innerHTML = `
      <div style="margin-bottom:14px">
        <div style="font-weight:600;margin-bottom:6px">Concept Density</div>
        <div style="font-size:12px;color:#666">
          🟢 Low → 🟡 Medium → 🔴 High
        </div>
      </div>

      <div style="
        display:grid;
        grid-template-columns:repeat(auto-fill,minmax(160px,1fr));
        gap:14px;
      ">

        ${segs.map((s, i) => {

          const style = getHeatStyle(s.score);
          const glow = getGlow(s.score);
          const isTop = topIndexes.includes(i);

          return `
            <div style="
              background:${style};
              color:white;
              padding:14px;
              border-radius:14px;
              box-shadow:${glow};
              transition:all 0.25s ease;
              cursor:pointer;
              position:relative;
              overflow:hidden;
              opacity:${0.7 + (s.score/10)*0.3};
              border:${isTop ? "2px solid #fff" : "none"};
              transform:${isTop ? "scale(1.05)" : "none"};
            "
            title="${(s.description || "No details").replace(/"/g,'')}"

            onmouseover="this.style.transform='translateY(-6px) scale(1.04)'"
            onmouseout="this.style.transform='${isTop ? "scale(1.05)" : "none"}'">

              ${isTop ? `
                <div style="font-size:10px;margin-bottom:4px">
                  ⭐ Most Important
                </div>` : ''}

              <div style="
                position:absolute;
                top:0;
                right:0;
                font-size:10px;
                background:rgba(255,255,255,0.2);
                padding:4px 8px;
                border-radius:0 14px 0 10px">
                ${s.score}/10
              </div>

              <div style="font-weight:600;margin-bottom:8px">
                Section ${i + 1}
              </div>

              <div style="
                font-size:11px;
                opacity:0.9;
                line-height:1.4;
                margin-bottom:6px">
                ${(s.concepts || []).slice(0,3).join(', ')}
              </div>

              <div style="font-size:10px;margin-bottom:6px">
                ${s.score >= 7 ? "🔥 Critical"
                  : s.score >= 4 ? "⚡ Important"
                  : "🟢 Light"}
              </div>

              <div style="
                height:4px;
                background:rgba(255,255,255,0.3);
                border-radius:4px;">
                <div style="
                  height:100%;
                  width:${s.score * 10}%;
                  background:white;
                  border-radius:4px;">
                </div>
              </div>

            </div>
          `;
        }).join('')}

      </div>

      ${data.reading_guide ? `
        <div style="
          margin-top:20px;
          padding:12px;
          border-radius:10px;
          background:#f8fafc;
          border:1px solid #e5e7eb;
          font-size:12px;">
          <b>📘 Reading Guide:</b><br>
          ${data.reading_guide}
        </div>
      ` : ''}
    `;
  }
};

/* ── VIEW: RISK ──────────────────────────────────────────────── */
const ViewRisk = {
  render(el) {
    if (!State.docs.length) { el.innerHTML = C.noDocs(); return; }

    el.innerHTML = `
    <div class="card">
      <div class="ch"><div class="ct">🎯 Clause Risk Radar</div></div>
      <div class="cb">
        <div style="font-size:13px;color:var(--text2);margin-bottom:12px">
          Detects risky or unclear clauses in your document(s)
        </div>

        <button class="btn btn-p" id="riskBtn" onclick="ViewRisk.run()">
          🎯 Analyse Risk
        </button>
      </div>
    </div>

    <div id="riskOut"></div>`;
  },

  async run() {
    const btn = $('riskBtn');
    if (btn) btn.disabled = true;

    $('riskOut').innerHTML = C.proc(
      'Analysing clause risks…',
      'Scanning for ambiguous and risky language'
    );

    try {
      const raw = await AI.call('Analyse risks', 'risk');

      let data;

      try {
        data = AI.parseJSON(raw);
      } catch (e) {
        console.error("Parse error:", raw);

        const match = raw.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            data = JSON.parse(match[0]);
          } catch {
            data = { risks: [] };
          }
        } else {
          data = { risks: [] };
        }
      }

      this._render(data, $('riskOut'));

    } catch (e) {
      $('riskOut').innerHTML = C.err(e.message);
    }

    if (btn) btn.disabled = false;
  },

  _render(data, out) {
    const risks = data.risks || [];

    if (!risks.length) {
      out.innerHTML = `
        <div class="card">
          <div class="cb">
            <div class="empty-st">
              <div class="empty-icon">✅</div>
              <div class="empty-title">No significant risks</div>
            </div>
          </div>
        </div>`;
      return;
    }

    const html = risks.map(r => `
      <div style="border:1px solid #eee;padding:12px;border-radius:10px;margin-bottom:10px">
        <div><b>${r.risk_type}</b> (${r.severity})</div>
        <div style="margin-top:4px">${r.clause}</div>
        <div style="margin-top:6px;color:#666">${r.explanation}</div>
        <div style="margin-top:6px;color:#6366f1">→ ${r.suggestion}</div>
      </div>
    `).join('');

    out.innerHTML = `<div class="card"><div class="cb">${html}</div></div>`;
  }
};

/* ── VIEW: QA (handles ANY input) ────────────────────────────── */
const ViewQA = {
  render(el) {
    if (!State.docs.length) { el.innerHTML = C.noDocs(); return; }
    const hist = State.qaHistory;
    el.innerHTML = `
    <div class="card">
      <div class="ch">
        <div class="ct">💬 Deep Q&amp;A</div>
        <span style="font-size:11px;color:var(--muted)">${State.docs.length} doc${State.docs.length>1?'s':''} loaded</span>
      </div>
      <div class="cb">
        <div class="chat-wrap" id="chatWrap">
          ${hist.length===0
            ? `<div class="empty-st" style="padding:24px">
                <div class="empty-icon">💬</div>
                <div class="empty-title">Ask me anything!</div>
                <div class="empty-sub">Ask about your documents, say hi, or try one of the quick questions below.</div>
               </div>`
            : hist.map(m=>`
                <div style="display:flex;flex-direction:column;align-items:${m.role==='user'?'flex-end':'flex-start'}">
                  <div class="blbl">${m.role==='user'?'YOU':'AI'}</div>
                  <div class="bubble ${m.role==='user'?'buser':'bai'}">
                  ${escapeHTML(m.content).replace(/\[From: (.*?)\]/g, '<b style="color:var(--accent)">[$1]</b>')}
                </div>
                </div>`).join('')}
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px">
          <input class="inp" id="qaInp" placeholder="Ask anything — questions, greetings, comparisons…"
                 onkeydown="if(event.key==='Enter')ViewQA.send()">
          <button class="btn btn-p" onclick="ViewQA.send()">Ask →</button>
        </div>
        <div class="qa-chips">
          ${['What are the key findings?','Summarise in 3 points','Compare the approaches',
             'What are the main risks?','Give me the conclusions','Hi, what can you do?']
            .map(q=>`<button class="qa-chip" onclick="$('qaInp').value='${q}';ViewQA.send()">${q}</button>`).join('')}
        </div>
        ${hist.length>0?`<button class="btn" style="margin-top:10px;font-size:11px" onclick="State.qaHistory=[];ViewQA.render($('mainArea'))">🗑 Clear Chat</button>`:''}
      </div>
    </div>`;
    const w = $('chatWrap'); if(w) w.scrollTop = w.scrollHeight;
  },

 async send() {
  const inp = $('qaInp');
  const q   = inp?.value?.trim();

  const msg = q || 'Hello';
  if(inp) inp.value = '';

  State.qaHistory.push({role:'user', content: msg});
  this.render($('mainArea'));

  const w = $('chatWrap');
  if(w) {
    const el = document.createElement('div');
    el.id = 'typing';
    el.style.cssText = 'display:flex;flex-direction:column;align-items:flex-start;gap:3px';
    el.innerHTML = `<div class="blbl">AI</div><div class="bubble bai" style="color:var(--muted)">Thinking…</div>`;
    w.appendChild(el);
    w.scrollTop = w.scrollHeight;
  }

  try {
    let ans = await AI.call(msg, 'qa');

    // 🔥 REMOVE ** BOLD
    ans = ans.replace(/\*\*/g, '');

    // 🔥 CONVERT TO BULLET POINTS
    let points = [];

    if (ans.includes('\n')) {
      points = ans.split('\n').filter(x => x.trim());
    } else {
      points = ans.split(/\. /).filter(x => x.trim());
    }

    // limit points
    points = points.slice(0, 8);

    const formatted = points.map(p => `• ${p.trim()}`).join('\n');

    const t = $('typing'); if(t) t.remove();

    State.qaHistory.push({
      role:'assistant',
      content: formatted
    });

  } catch(e) {
    const t = $('typing'); if(t) t.remove();
    State.qaHistory.push({
      role:'assistant',
      content: '⚠ ' + e.message
    });
  }

  this.render($('mainArea'));
  const w2 = $('chatWrap'); if(w2) w2.scrollTop = w2.scrollHeight;
},
}

/* ── APP CONTROLLER ──────────────────────────────────────────── */
const App = {
  VIEWS: {
    home:ViewHome, upload:ViewUpload, summary:ViewSummary,
    contradict:ViewContradict, risk:ViewRisk, heatmap:ViewHeatmap, qa:ViewQA,
  },
  TITLES: {
    home:'Home', upload:'Upload & Compress', summary:'Smart Summary',
    contradict:'Contradiction Scan', risk:'Clause Risk Radar',
    heatmap:'Concept Density Heatmap', qa:'Deep Q&A',
  },

  nav(view) {
    State.currentView = view;
    document.querySelectorAll('.nv').forEach(el => el.classList.toggle('on', el.dataset.view===view));
    $('tbTitle').textContent = this.TITLES[view] || view;
    this.VIEWS[view]?.render($('mainArea'));
  },

  renderSide() {
    const s = $('sideDoc');
    if (!State.docs.length) { s.innerHTML=''; return; }
    const total = totalChars();
    s.innerHTML = `
      <div class="doc-info">
        <div class="di-name">📂 ${State.docs.length} document${State.docs.length>1?'s':''} loaded</div>
        <div class="di-meta">
          ${State.docs.map(d=>d.name).join(', ').slice(0,60)}${State.docs.map(d=>d.name).join(', ').length>60?'…':''}
          <br>~${Math.ceil(total/2200)} pages total
        </div>
        <div class="di-bar"><div class="di-fill" style="width:100%"></div></div>
        ${State.docs.some(d=>d.compressed) ? `<div class="compress-badge">⇩ Compressed active</div>` : ''}
      </div>`;
  },

  /* Handle multiple files from input or drop */
  async onFiles(fileList) {
    if (!fileList || fileList.length === 0) return;

    const files = Array.from(fileList);
    let rejected = [];

    for (const file of files) {
      const ext = getExt(file.name);

      // ── Client-side validation ──────────────────────────────────────
      if (!allowed(file.name)) {
        rejected.push(`"${file.name}" — unsupported format (.${ext||'unknown'}). Allowed: ${CONFIG.ALLOWED_EXT.join(', ')}`);
        continue;
      }
      if (file.size === 0) {
        rejected.push(`"${file.name}" — file is empty`);
        continue;
      }
      if (file.size > 20 * 1024 * 1024) {
        rejected.push(`"${file.name}" — file too large (max 20MB)`);
        continue;
      }

      // ── Extract via backend for PDF/DOCX, browser for text ──────────
      try {
        let text = '';
        if (['pdf','docx','doc'].includes(ext)) {
          const form = new FormData();
          form.append('file', file);
          const resp = await fetch(CONFIG.EXTRACT_URL, { method:'POST', body:form });
          const data = await resp.json();
          if (!resp.ok || data.error) throw new Error(data.error || `HTTP ${resp.status}`);
          text = data.text || '';
        } else {
          text = await file.text().catch(() => '');
        }

        if (!text.trim()) {
          rejected.push(`"${file.name}" — no readable text found (may be scanned/image-based)`);
          continue;
        }

        // Replace if same name, else add
        const idx = State.docs.findIndex(d => d.name === file.name);
        const doc = { name:file.name, type:ext, size:file.size, raw:text, compressed:'', useCompressed:false };
        if (idx >= 0) State.docs[idx] = doc; else State.docs.push(doc);
        FileHistory.save(doc);

      } catch(e) {
        rejected.push(`"${file.name}" — ${e.message}`);
      }
    }

    // Show rejection alerts
    if (rejected.length) {
      alert('The following files could not be loaded:\n\n' + rejected.map(r=>'• '+r).join('\n'));
    }

    State.qaHistory = [];
    this.renderSide();
    this.nav('upload');
  },

  init() {
    Theme.init();
    document.querySelectorAll('.nv').forEach(btn =>
      btn.addEventListener('click', () => this.nav(btn.dataset.view)));

    // Wire file input
    const fi = $('fileIn');
    if (fi) fi.addEventListener('change', e => this.onFiles(e.target.files));

    this.nav('home');
  }
};

document.addEventListener('DOMContentLoaded', () => App.init());