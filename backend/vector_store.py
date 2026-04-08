"""
backend/vector_store.py
Exported _model so server.py can use it directly for QA retrieval.
"""
import faiss
import numpy as np
from sentence_transformers import SentenceTransformer

_model = SentenceTransformer("all-MiniLM-L6-v2")
EMBEDDING_DIM = 384


def create_index(chunks: list[str]):
    if not chunks:
        return faiss.IndexFlatIP(EMBEDDING_DIM), np.empty((0, EMBEDDING_DIM), dtype='float32')
    embeddings = _model.encode(chunks, show_progress_bar=False)
    embeddings = np.array(embeddings, dtype='float32')
    faiss.normalize_L2(embeddings)
    index = faiss.IndexFlatIP(EMBEDDING_DIM)
    index.add(embeddings)
    return index, embeddings


def search_index(query: str, index, chunks: list[str], k: int = 5) -> list[str]:
    if not chunks or index.ntotal == 0:
        return []
    k = min(k, len(chunks))
    q = _model.encode([query], show_progress_bar=False)
    q = np.array(q, dtype='float32')
    faiss.normalize_L2(q)
    _, I = index.search(q, k)
    return [chunks[i] for i in I[0] if i < len(chunks)]
