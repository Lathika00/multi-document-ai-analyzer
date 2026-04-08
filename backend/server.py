"""
CDMIRP — backend/server.py  (Multi-Document Edition)
All fixes:
  • Multi-file upload with per-doc source tracking
  • /api/extract  — single file (used by frontend per file)
  • /api/ai       — accepts doc_list: [{name, text}] + legacy single context
  • Contradiction — practical-only, no over-flagging
  • Heatmap       — returns rich data for informative frontend rendering
  • QA            — handles ANY input (greetings, casual, questions)
  • Compress      — works on combined text
  • Input validation — enforced server-side
"""

import os, re, io, json, traceback
from concurrent.futures import ThreadPoolExecutor, as_completed
from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
from groq import Groq
from backend.chunker import chunk_text
from backend.vector_store import create_index, search_index

try:
    import pdfplumber; PDF_OK = True
except ImportError:
    PDF_OK = False

try:
    from docx import Document as DocxDocument; DOCX_OK = True
except ImportError:
    DOCX_OK = False

# ── Config ─────────────────────────────────────────────────────────────────
GROQ_API_KEY   = os.environ.get("GROQ_API_KEY", "")
GROQ_MODEL     = "llama-3.1-8b-instant"
TOP_K_CHUNKS   = int(os.environ.get("TOP_K_CHUNKS", 6))
ALLOWED_EXT    = {'pdf', 'docx', 'doc', 'txt', 'md', 'csv', 'json'}

groq_client = Groq(api_key=GROQ_API_KEY)

app = Flask(__name__,
    static_folder=os.path.join(os.path.dirname(__file__), '..', 'frontend'),
    static_url_path='')
CORS(app)

# ══════════════════════════════════════════════════════════════════════════
#  HELPERS
# ══════════════════════════════════════════════════════════════════════════

def _clean(text: str) -> str:
    t = re.sub(r'[^\x20-\x7E\n]', ' ', text)
    return re.sub(r'[^\S\n]{2,}', ' ', t).strip()

def _ext(filename: str) -> str:
    return filename.rsplit('.', 1)[-1].lower() if '.' in filename else ''

def _extract_text(file_bytes: bytes, filename: str) -> str:
    ext = _ext(filename)
    if ext in ('txt', 'md', 'csv'):
        return file_bytes.decode('utf-8', errors='replace')
    elif ext == 'json':
        raw = file_bytes.decode('utf-8', errors='replace')
        try:    return json.dumps(json.loads(raw), indent=2)
        except: return raw
    elif ext == 'pdf':
        if not PDF_OK:
            raise RuntimeError('pdfplumber not installed. Run: pip install pdfplumber')
        pages = []
        with pdfplumber.open(io.BytesIO(file_bytes)) as pdf:
            for page in pdf.pages:
                t = page.extract_text()
                if t: pages.append(t)
        return '\n\n'.join(pages)
    elif ext in ('docx', 'doc'):
        if not DOCX_OK:
            raise RuntimeError('python-docx not installed. Run: pip install python-docx')
        doc = DocxDocument(io.BytesIO(file_bytes))
        return '\n'.join(p.text for p in doc.paragraphs if p.text.strip())
    else:
        return file_bytes.decode('utf-8', errors='replace')


# ══════════════════════════════════════════════════════════════════════════
#  CONTRADICTION — practical, meaning-based, no over-flagging
# ══════════════════════════════════════════════════════════════════════════

CONTRADICT_SYS = """You are a STRICT contradiction detector.

A contradiction ONLY exists if:
- Two statements describe the SAME fact
- AND they CANNOT both be true at the same time

DO NOT FLAG:
- Different aspects of same topic
- Cause vs effect
- Aim vs outcome
- Similar meaning sentences
- Paraphrases
- General statements (e.g. "makes a difference")
- Complementary statements
- Timeline sequences (before/after events)

ONLY FLAG IF:
- Same event has conflicting dates
- Same value has different numbers
- Same fact is both true and false

Examples of REAL contradictions:
- "The event happened on Jan 10" vs "The event happened on Feb 10"
- "Accuracy is 90%" vs "Accuracy is 70%"

Return ONLY JSON:
{
  "contradictions": [...],
  "clean": true/false
}

If no REAL contradictions:
{"contradictions": [], "clean": true, "message": "No genuine contradictions found"}
"""
def _scan_one_chunk(args):
    chunk_str, idx, source = args

    try:
        r = groq_client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {
                    "role": "system",
                    "content": """
You are a STRICT logical analyzer.

Task:
Compare statements within the given text and classify their relationship.

Rules:

1. CONTRADICTION
- Same fact
- Cannot both be true

2. CONTRAST
- Same topic but different perspective

3. AGREEMENT
- Same meaning or supports each other

IMPORTANT:
- Do NOT force contradictions

Return ONLY valid JSON:
{
  "results": [
    {
      "statement_a": "...",
      "statement_b": "...",
      "label": "Contradiction | Contrast | Agreement",
      "reason": "..."
    }
  ]
}

If nothing meaningful:
{"results": []}
"""
                },
                {
                    "role": "user",
                    "content": f"""
Compare statements within this text:

{chunk_str}
"""
                }
            ],
            temperature=0.1,
            max_tokens=700,
        )

        raw = r.choices[0].message.content.strip()

        match = re.search(r'\{[\s\S]*\}', raw)
        if not match:
            return []

        data = json.loads(match.group())
        items = data.get('results', [])

        for item in items:
            item['source'] = source
            item['section'] = idx + 1

        return items

    except Exception as e:
        print(f"[Contradiction] chunk {idx+1} ({source}) failed: {e}")
        return []


def _dedup(results):
    seen = set()
    unique = []

    for c in results:
        a = (c.get('statement_a') or '')[:80].lower().strip()
        b = (c.get('statement_b') or '')[:80].lower().strip()

        key = tuple(sorted([a, b]))

        if key not in seen:
            seen.add(key)
            unique.append(c)

    return unique

# ══════════════════════════════════════════════════════════════════════════
#  ROUTES — static files
# ══════════════════════════════════════════════════════════════════════════

@app.route('/')
def index():
    return send_from_directory(app.static_folder, 'index.html')

@app.route('/<path:path>')
def static_proxy(path):
    full = os.path.join(app.static_folder, path)
    if os.path.isfile(full):
        return send_from_directory(app.static_folder, path)
    return send_from_directory(app.static_folder, 'index.html')


# ══════════════════════════════════════════════════════════════════════════
#  /api/extract — single file extraction (called per file from frontend)
# ══════════════════════════════════════════════════════════════════════════

@app.route('/api/extract', methods=['POST'])
def extract():
    if 'file' not in request.files:
        return jsonify({'error': 'No file provided'}), 400

    file     = request.files['file']
    filename = file.filename or 'unknown'
    ext      = _ext(filename)

    # ── Strict format validation ────────────────────────────────────────
    if ext not in ALLOWED_EXT:
        return jsonify({
            'error': f'Unsupported file format ".{ext}". '
                     f'Allowed formats: {", ".join(sorted(ALLOWED_EXT)).upper()}'
        }), 415

    if not filename.strip() or filename == '.':
        return jsonify({'error': 'Invalid filename'}), 400

    try:
        raw_bytes = file.read()
        if len(raw_bytes) == 0:
            return jsonify({'error': 'File is empty'}), 400
        if len(raw_bytes) > 20 * 1024 * 1024:  # 20 MB limit
            return jsonify({'error': 'File too large. Maximum size is 20 MB'}), 413

        text = _extract_text(raw_bytes, filename)

        if not text or not text.strip():
            return jsonify({'error': 'Could not extract any readable text from this file. '
                                     'The file may be scanned/image-based or empty.'}), 422

    except RuntimeError as e:
        return jsonify({'error': str(e)}), 500
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': f'Extraction failed: {str(e)}'}), 500

    return jsonify({
        'filename': filename,
        'ext'     : ext,
        'length'  : len(text),
        'text'    : text,
    })


# ══════════════════════════════════════════════════════════════════════════
#  /api/ai — main analysis endpoint
#  Accepts EITHER:
#    { doc_list: [{name, text}, ...], user, mode }   ← new multi-doc
#    { context: "...", user, mode }                  ← legacy single-doc
# ══════════════════════════════════════════════════════════════════════════

@app.route('/api/ai', methods=['POST'])
def ai_call():
    body  = request.get_json(force=True)
    query = body.get('user', '').strip()
    mode  = body.get('mode', 'qa')

    if not GROQ_API_KEY:
        return jsonify({'error': 'GROQ_API_KEY not set — run: export GROQ_API_KEY=gsk_...'}), 500

    # ── Build doc_list from either new or legacy format ──────────────────
    doc_list = body.get('doc_list')           # [{name, text}, ...]
    if not doc_list:
        legacy = body.get('context', '').strip()
        if not legacy:
            return jsonify({'error': 'No document text provided'}), 400
        doc_list = [{'name': 'document', 'text': legacy}]

    if not doc_list:
        return jsonify({'error': 'No documents loaded'}), 400

    # QA allows empty query (handles greetings too); other modes need content
    if mode != 'qa' and not query:
        return jsonify({'error': 'Please enter a query or instruction'}), 400

    try:
        # ── Build tagged chunks from all docs ────────────────────────────
        tagged_chunks = []   # [{'text': ..., 'source': filename}]
        for doc in doc_list:
            clean = _clean(doc.get('text', ''))
            if not clean:
                continue
            chunks = chunk_text(clean)
            for c in chunks:
                tagged_chunks.append({'text': c, 'source': doc.get('name', 'document')})

        if not tagged_chunks:
            return jsonify({'error': 'No readable content found in documents'}), 400

        all_texts = [c['text'] for c in tagged_chunks]
        doc_names = list({d['name'] for d in doc_list})
        doc_count = len(doc_names)

        # ── CONTRADICTION ────────────────────────────────────────────────
        if mode == 'contradict':
            scan = tagged_chunks[:min(20, len(tagged_chunks))]
            print(f"[Contradiction] scanning {len(scan)} chunks across {len(doc_names)} doc(s)")

            all_items = []

            with ThreadPoolExecutor(max_workers=8) as pool:
                futures = {
                    pool.submit(_scan_one_chunk, (c['text'], i, c['source'])): i
                    for i, c in enumerate(scan)
                }
                for future in as_completed(futures):
                    all_items.extend(future.result())

            unique = _dedup(all_items)
            print(f"[Contradiction] raw={len(all_items)} deduped={len(unique)}")

            return jsonify({'text': json.dumps({
                "contradictions": unique,
                "clean": len(unique) == 0,
                "message": "No genuine contradictions found" if not unique else f"{len(unique)} contradictions found"
            })})
           

        # ── SUMMARY ──────────────────────────────────────────────────────
        elif mode == 'summary':
            combined = '\n\n---\n\n'.join(
                f"[Document: {d['name']}]\n{_clean(d['text'])}"
                for d in doc_list
            )
            segs   = [combined[i:i+1800] for i in range(0, min(len(combined), 30000), 1800)]
            partials = []
            for i, seg in enumerate(segs[:8]):
                r = groq_client.chat.completions.create(
                    model=GROQ_MODEL,
                    messages=[
                        {"role": "system", "content":
                        "You are extracting KEY INFORMATION.\n\n"
                        "From this section, return ONLY:\n"
                        "- Important concepts\n"
                        "- Key findings\n"
                        "- Numbers/data\n"
                        "- Comparisons\n\n"
                        "Use bullet points only. No paragraphs."},
                        {"role": "user", "content": seg}
                    ],
                    temperature=0.2, max_tokens=400,
                )
                partials.append(f"[Section {i+1}]\n" + r.choices[0].message.content.strip())
            context = "\n\n".join(partials)
            docs_label = ", ".join(doc_names)
            if doc_count == 1:
                sys_msg = (
                        "You are an expert document analyst.\n\n"
                        "Generate a structured summary.\n\n"

                        "FORMAT:\n"
                        "OVERVIEW\n"
                        "KEY CONCEPTS\n"
                        "MAIN FINDINGS\n"
                        "CRITICAL DETAILS\n"
                        "CONCLUSION\n\n"

                        "RULES:\n"
                        "- Use bullet points (▸)\n"
                        "- Be clear and specific\n"
                )
            else:
                sys_msg = (
                        "You are a MULTI-DOCUMENT analyst.\n\n"

                        "You are given multiple documents.\n"
                        "Compare and analyse them.\n\n"

                        "FORMAT:\n"
                        "OVERVIEW\n"
                        "KEY POINTS PER DOCUMENT\n"
                        "SIMILARITIES\n"
                        "DIFFERENCES\n"
                        "CONCLUSION\n\n"

                        "RULES:\n"
                        "- Always mention document names\n"
                        "- Use bullet points (▸)\n"
                        "- Be clear and structured\n"
                )
            
            if doc_count == 1:
                usr_msg = (
                    f"Document: {docs_label}\n\n"
                    "Summarise this document clearly.\n\n"
                    f"{context}"
                )
            else:
                usr_msg = (
                    f"Documents: {docs_label}\n\n"
                    "Below are section summaries from multiple documents.\n\n"
                    "Your task:\n"
                    "1. First summarise EACH document separately\n"
                    "2. Then give a COMBINED analysis\n"
                    "3. Highlight similarities and differences\n\n"
                    f"{context}"
                )
            

        # ── QA (handles any input — greetings, questions, casual) ────────
            # Even if user says "hi", respond naturally
            if not query:
                query = "Hello"

            # Detect casual/greeting — skip doc retrieval
            casual_patterns = re.compile(
                r'^(hi|hello|hey|good morning|good afternoon|good evening|'
                r'thanks|thank you|ok|okay|sure|got it|yes|no|bye|goodbye|'
                r'what is this|what can you do|help|how are you|who are you)'
                r'[\s!?.]*$', re.IGNORECASE
            )
            if casual_patterns.match(query.strip()):
                sys_msg = (
                    "You are an expert MULTI-DOCUMENT analyst.\n\n"

                    "You are given content from MULTIPLE documents.\n"

                    "Your job:\n"
                    "- Identify which document contains what information\n"
                    "- Compare information across documents when relevant\n"
                    "- Highlight similarities and differences\n"
                    "- Always mention the source document name\n\n"

                    "STRICT RULES:\n"
                    "- Do NOT mix up sources\n"
                    "- If multiple documents discuss the same topic → compare them\n"
                    "- If only one document contains info → say which one\n"
                    "- If not found → say clearly\n"
                )
                usr_msg = query
            else:
                # RAG retrieval across all docs
                index, _ = create_index(all_texts)
                top_indices = []
                try:
                    import numpy as np
                    from backend.vector_store import _model
                    q_emb = _model.encode([query], show_progress_bar=False)
                    q_emb = np.array(q_emb, dtype='float32')
                    import faiss
                    faiss.normalize_L2(q_emb)
                    k = min(TOP_K_CHUNKS, len(all_texts))
                    _, I = index.search(q_emb, k)
                    top_indices = I[0].tolist()
                except Exception:
                    top_indices = list(range(min(TOP_K_CHUNKS, len(tagged_chunks))))

                relevant = [tagged_chunks[i] for i in top_indices if i < len(tagged_chunks)]
                context  = '\n\n'.join(
                    f"[From: {c['source']}]\n{c['text']}" for c in relevant
                )
                sys_msg = (
                    "You are a smart and helpful document assistant.\n\n"

                    "You are given content from one or more documents.\n\n"

                    "Your job:\n"
                    "- Understand the user's question\n"
                    "- Answer clearly and naturally (like a human assistant)\n"
                    "- Use document content as the main source\n"
                    "- If exact answer is not found, infer logically from available information\n"
                    "- If still unclear, say what you can understand\n\n"

                    "Guidelines:\n"
                    "- Be conversational, not robotic\n"
                    "- Keep answers clear and structured\n"
                    "- Mention document name when relevant\n"
                    "- Do NOT say 'I couldn't find...' unless absolutely no clue exists\n"
                )
                usr_msg = f"Document context:\n{context}\n\nQuestion: {query}"

        elif mode == 'qa':
            query = body.get('user', '').strip()

            if not query:
                query = "Hello"
   
            casual_patterns = re.compile(
                r'^(hi|hello|hey|good morning|good afternoon|good evening|'
                r'thanks|thank you|ok|okay|sure|got it|yes|no|bye|goodbye|'
                r'what is this|what can you do|help|how are you|who are you)'
                r'[\s!?.]*$', re.IGNORECASE
            )

            # 👉 Greeting / casual
            if casual_patterns.match(query):
                sys_msg = "You are a friendly AI assistant."
                usr_msg = query

            else:
                # 👉 RAG logic (your existing)
                index, _ = create_index(all_texts)

                try:
                    import numpy as np
                    from backend.vector_store import _model
                    import faiss

                    q_emb = _model.encode([query], show_progress_bar=False)
                    q_emb = np.array(q_emb, dtype='float32')
                    faiss.normalize_L2(q_emb)

                    k = min(5, len(all_texts))
                    _, I = index.search(q_emb, k)

                    relevant = [tagged_chunks[i] for i in I[0] if i < len(tagged_chunks)]

                except:
                    relevant = tagged_chunks[:5]

                context = '\n\n'.join(
                    f"[From: {c['source']}]\n{c['text']}" for c in relevant
                )

                sys_msg = (
                    "You are a smart AI assistant. Answer clearly and naturally. "
                    "Use document context if available."
                )

                usr_msg = f"{context}\n\nQuestion: {query}"
                combined = '\n\n'.join(_clean(d['text'])[:3000] for d in doc_list)
            
        # ── RISK ─────────────────────────────────────────────────────────
        elif mode == 'risk':
            combined = '\n\n'.join(_clean(d['text'])[:3000] for d in doc_list)
            sys_msg = (
                'You are a senior legal and academic risk analyst. '
                'Identify genuinely risky, ambiguous, or one-sided clauses. '
                'Return ONLY valid JSON:\n'
                '{"risks":[{"clause":"verbatim or paraphrased clause",'
                '"risk_type":"AMBIGUITY|ONE_SIDED|PENALTY|LIABILITY|VAGUE_DATE|MISSING_TERM|OTHER",'
                '"severity":"HIGH|MEDIUM|LOW","location":"section hint",'
                '"explanation":"why risky","suggestion":"how to fix"}],'
                '"overall_risk":"HIGH|MEDIUM|LOW","summary":"one sentence assessment"}'
            )
            usr_msg = f"Analyse these documents for risky clauses:\n\n{combined}"

        # ── HEATMAP ──────────────────────────────────────────────────────
        elif mode == 'heatmap':

            topic = body.get('topic', '').strip()

            combined = '\n\n'.join(_clean(d['text']) for d in doc_list)
            chunks = chunk_text(combined)

            segs = [c[:600] for c in chunks[:min(12, len(chunks))]]

            if len(segs) < 5:
                segs = chunks[:5] if len(chunks) >= 5 else chunks

            numbered = '\n\n'.join(f'[Segment {i+1}]: {s}' for i, s in enumerate(segs))

            sys_msg = (
                "Return ONLY valid JSON. No extra text.\n"
                "Use double quotes. No trailing commas.\n\n"
                f"There are exactly {len(segs)} segments.\n\n"
                '{"segments":[{"score":7,"concepts":["c1","c2"],"description":"text"}],'
                '"top_concepts":["c1","c2","c3","c4","c5"],'
                '"reading_guide":"text"}'
            )

            usr_msg = f"Analyze these:\n\n{numbered}"

            # ✅ CORRECT LLM CALL
            resp = groq_client.chat.completions.create(
                model=GROQ_MODEL,
                messages=[
                    {"role": "system", "content": sys_msg},
                    {"role": "user", "content": usr_msg},
                ],
                temperature=0.2,
                max_tokens=1000,
            )

            raw_output = resp.choices[0].message.content.strip()

            # ✅ SAFE JSON
            def safe_json(text):
                match = re.search(r'\{[\s\S]*\}', text)
                if match:
                    try:
                        return json.loads(match.group())
                    except:
                        pass
                return {"segments": []}

            clean = safe_json(raw_output)

            return jsonify({'text': json.dumps(clean)})

        else:
            return jsonify({'error': f'Unknown mode: {mode}'}), 400

        # ── Final Groq call (not for QA casual which already set sys/usr) ─
        resp = groq_client.chat.completions.create(
            model=GROQ_MODEL,
            messages=[
                {"role": "system", "content": sys_msg},
                {"role": "user",   "content": usr_msg},
            ],
            temperature=0.3,
            max_tokens=1024,
        )
        result = (resp.choices[0].message.content or "").strip()
        return jsonify({'text': result})

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500

# ══════════════════════════════════════════════════════════════════════════
#  /api/compress
# ══════════════════════════════════════════════════════════════════════════

@app.route('/api/compress', methods=['POST'])
def compress():
    body  = request.get_json(force=True)
    text  = body.get('text', '')
    level = int(body.get('level', 2))
    if not text:
        return jsonify({'error': 'No text provided'}), 400
    t = text
    if level >= 1:
        t = re.sub(
            r'\b(the|a|an|is|are|was|were|be|been|have|has|had|do|does|did|'
            r'will|would|could|should|may|might|to|of|in|on|at|by|for|with|'
            r'as|from|and|or|but|so|if|it|its|this|that|these|those)\b',
            ' ', t, flags=re.IGNORECASE)
        t = re.sub(r'\s{2,}', ' ', t)
    if level >= 2:
        t = re.sub(r'\s*\n\s*', '\n', t)
        t = re.sub(r'\n{3,}', '\n\n', t)
        t = re.sub(r'[^\S\n]{2,}', ' ', t)
    if level >= 3:
        seen, sentences = set(), []
        for s in re.split(r'[.!?]+', t):
            k = s.strip().lower()[:40]
            if k and k not in seen:
                seen.add(k); sentences.append(s.strip())
        t = '. '.join(sentences)
    t = t.strip()
    return jsonify({'compressed': t, 'ratio': round((1 - len(t) / max(len(text), 1)) * 100)})


# ══════════════════════════════════════════════════════════════════════════
#  /api/health
# ══════════════════════════════════════════════════════════════════════════

@app.route('/api/health')
def health():
    return jsonify({
        'status'   : 'ok',
        'model'    : GROQ_MODEL,
        'groq_key' : 'SET ✓' if GROQ_API_KEY else 'MISSING ✗',
        'pdf'      : 'ok' if PDF_OK  else 'missing — pip install pdfplumber',
        'docx'     : 'ok' if DOCX_OK else 'missing — pip install python-docx',
    })

if __name__ == '__main__':
    port  = int(os.environ.get('PORT', 5000))
    debug = os.environ.get('FLASK_DEBUG', 'false').lower() == 'true'
    print(f'  CDMIRP (Multi-Doc)  →  http://localhost:{port}')
    print(f'  Model               →  {GROQ_MODEL}')
    print(f'  Groq key            →  {"SET ✓" if GROQ_API_KEY else "NOT SET ✗"}')
    app.run(host='0.0.0.0', port=port, debug=debug)
