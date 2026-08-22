# CDMIRP — Cognitive Multi-Document Intelligence & Retrieval Platform

A multi-document AI analysis platform that combines **Retrieval-Augmented Generation (RAG)**, semantic search, and AI-powered document analysis to help users understand and interact with multiple documents.

## 🚀 Features

- 📄 **Multi-Document Analysis** — Upload and analyze multiple documents.
- 🔎 **Semantic Search** — Finds relevant document content using vector embeddings.
- 🤖 **RAG-based Question Answering** — Retrieves relevant context before generating answers.
- 📝 **Smart Summary** — Generates document summaries based on selected mode and depth.
- ⚠️ **Contradiction Detection** — Identifies potentially conflicting information.
- 🛡️ **Clause Risk Radar** — Highlights potentially ambiguous or risky clauses.
- 🗺️ **Concept Density Heatmap** — Visualizes concept distribution across document sections.
- 🗜️ **Smart Compression** — Reduces redundant content while preserving important information.
- 📊 **RAG Evaluation** — Evaluates retrieval using Precision@5, Recall@5, MRR, and latency.

---

## 🧠 Architecture

```text
                         User
                          │
                          ▼
                 ┌─────────────────┐
                 │   Web Frontend  │
                 │ HTML/CSS/JS     │
                 └────────┬────────┘
                          │
                          ▼
                 ┌─────────────────┐
                 │ Flask Backend   │
                 └────────┬────────┘
                          │
                          ▼
                 ┌─────────────────┐
                 │ Document        │
                 │ Extraction      │
                 └────────┬────────┘
                          │
                          ▼
                 ┌─────────────────┐
                 │ Text Chunking   │
                 │ 800 / 150       │
                 └────────┬────────┘
                          │
                          ▼
                 ┌─────────────────┐
                 │ Sentence        │
                 │ Transformer     │
                 │ Embeddings      │
                 └────────┬────────┘
                          │
                          ▼
                 ┌─────────────────┐
                 │ FAISS Vector    │
                 │ Index           │
                 └────────┬────────┘
                          │
                     Top-5 Chunks
                          │
                          ▼
                 ┌─────────────────┐
                 │ RAG / AI Layer  │
                 │ Context + Prompt│
                 └────────┬────────┘
                          │
                          ▼
                 ┌─────────────────┐
                 │ AI Response /   │
                 │ Analysis        │
                 └─────────────────┘

---
### 🔍 RAG Pipeline

```text
User Query
    ↓
Document Text
    ↓
Text Chunking
    ↓
Sentence Transformer Embeddings
    ↓
FAISS Vector Index
    ↓
Top-5 Semantic Retrieval
    ↓
Relevant Context
    ↓
Prompt Construction
    ↓
LLM / AI Layer
    ↓
Contextual Answer


### Retrieval Configuration

| Parameter | Value |
|---|---|
| Embedding Model | `all-MiniLM-L6-v2` |
| Chunk Size | 800 characters |
| Chunk Overlap | 150 characters |
| Retrieval Method | FAISS |
| Top-K | 5 |

---

### 📊 RAG Evaluation

The retrieval component was evaluated using **10 test cases**.

| Metric | Result |
|---|---:|
| Precision@5 | **1.000** |
| Recall@5 | **1.000** |
| MRR | **1.000** |
| Average Retrieval Latency | **11.2 ms** |

### Evaluation Setup

- **Test cases:** 10
- **Top-K:** 5
- **Embedding model:** `all-MiniLM-L6-v2`
- **Chunk size:** 800 characters
- **Chunk overlap:** 150 characters

> These results represent the 10 evaluation cases used for this project and are not intended as a universal benchmark

---

###🛠️ Technology Stack

### Backend
- Python
- Flask
- Sentence Transformers
- FAISS
- NumPy

### Frontend
- HTML
- CSS
- JavaScript

### AI / NLP
- Retrieval-Augmented Generation (RAG)
- Sentence Embeddings
- Semantic Search
- Hugging Face Inference API
- `google/flan-t5-large`

### Evaluation
- Precision@5
- Recall@5
- MRR
- Retrieval Latency
