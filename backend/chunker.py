"""
backend/chunker.py
Sliding-window character-level chunker with overlap.

chunk_size : characters per chunk  (default 800)
overlap    : characters re-used at the start of the next chunk (default 150)
             keeps sentences that straddle a boundary intact for retrieval.
"""


def chunk_text(text: str, chunk_size: int = 800, overlap: int = 150) -> list[str]:
    """
    Split *text* into overlapping fixed-size chunks.

    Returns a list of non-empty string chunks.
    """
    if not text or chunk_size <= 0:
        return []

    chunks = []
    start  = 0

    while start < len(text):
        end = start + chunk_size
        chunk = text[start:end].strip()
        if chunk:                          # skip empty slices at EOF
            chunks.append(chunk)
        start += chunk_size - overlap      # advance with overlap

    return chunks
