# CDMIRP — RAG Edition
## Cognitive Multi-Document Intelligence & Retrieval Platform

> Fully local RAG pipeline — no Anthropic API needed.
> Embeddings run on your machine. LLM via HuggingFace Inference API.

---

## Project Structure

```
cdmirp_rag/
├── frontend/
│   ├── index.html          — App shell
│   ├── style.css           — Dark theme stylesheet
│   └── app.js              — All view logic + AI wrapper
├── backend/
│   ├── __init__.py         — Makes backend a Python package
│   ├── server.py           — Flask server + RAG pipeline + file extraction
│   ├── chunker.py          — Sliding-window text chunker (800 chars, 150 overlap)
│   ├── vector_store.py     — FAISS index builder + semantic search
│   └── requirements.txt
└── README.md
```

---

## RAG Pipeline (per request)

```
User query
    │
    ▼
chunk_text(document)          ← 800-char sliding window, 150-char overlap
    │
    ▼
create_index(chunks)          ← sentence-transformers (all-MiniLM-L6-v2, local)
    │                            FAISS IndexFlatIP + L2-normalise → cosine similarity
    ▼
search_index(query, index)    ← top-5 relevant chunks retrieved
    │
    ▼
_build_prompt(mode, context)  ← task-specific prompt for flan-t5
    │
    ▼
HuggingFace Inference API     ← google/flan-t5-large (swappable via HF_MODEL env var)
    │
    ▼
{ text: "..." }               ← returned to frontend
```

**Summary / contradiction / risk / heatmap modes** skip retrieval and send the
full document (truncated to 5 000 chars) directly — these require whole-document
context that retrieval would fragment.

---

## Quick Start

### 1. Get a HuggingFace token
Free at [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens).
Only needs "Read" scope.

### 2. Install dependencies
```bash
cd backend
pip install -r requirements.txt
```
> First run downloads `all-MiniLM-L6-v2` (~80 MB) to your HuggingFace cache.

### 3. Set your token and run
```bash
export HF_API_KEY="hf_..."
python server.py
```

### 4. Open the app
[http://localhost:5000](http://localhost:5000)

---

## Environment Variables

| Variable        | Description                               | Default                  |
|-----------------|-------------------------------------------|--------------------------|
| `HF_API_KEY`    | HuggingFace API token (**required**)      | —                        |
| `HF_MODEL`      | HuggingFace model path                    | `google/flan-t5-large`   |
| `MAX_NEW_TOKENS`| Max tokens in LLM response                | `400`                    |
| `TEMPERATURE`   | LLM sampling temperature                  | `0.3`                    |
| `TOP_K_CHUNKS`  | Chunks retrieved per QA query             | `5`                      |
| `PORT`          | Server port                               | `5000`                   |
| `FLASK_DEBUG`   | Enable Flask debug mode                   | `false`                  |

---

## Swapping the LLM

The HuggingFace model is fully swappable:

```bash
# Larger, more capable
export HF_MODEL="google/flan-t5-xl"
export HF_MODEL="google/flan-ul2"

# Smaller / faster
export HF_MODEL="google/flan-t5-base"

# Open-source instruction models (need correct prompt format)
export HF_MODEL="mistralai/Mistral-7B-Instruct-v0.2"
```

> Note: flan-t5-large has a ~512 token input limit. For larger models that
> support longer context, increase `CTX_LIMIT` in `frontend/app.js`.

---

## Bugs Fixed vs Original

| File          | Bug | Fix |
|---------------|-----|-----|
| `server.py`   | Duplicate `@app.route('/api/ai')` decorator | Removed the second one |
| `server.py`   | `"Bearer "` with empty token hardcoded | Moved to `HF_API_KEY` env var |
| `app.js`      | `AI.stream()` called in `ViewQA` but method was removed | Replaced with `AI.call()` + typing indicator |
| `app.js`      | `ViewSummary.showChunkNav()` referenced but never defined | Implemented fully |
| `app.js`      | All `AI.call()` bodies missing `mode` field | Added correct `mode` to every call |
| `vector_store.py` | No guard when `chunks` is empty | Added early return for empty index |

---

## Features

| Feature | Description | Type |
|---------|-------------|------|
| Smart Summary | Full-doc summary with mode + depth options | Core |
| Contradiction Scan | Internal conflict detection with severity | Core |
| Smart Compress | Client-side stopword/dedup compression | Core |
| Deep QA | Conversational Q&A via RAG retrieval | Core |
| **Clause Risk Radar** | Flags ambiguous/risky clauses + suggestions | **Novel** |
| **Concept Density Heatmap** | Visual map of concept clustering across sections | **Novel** |
