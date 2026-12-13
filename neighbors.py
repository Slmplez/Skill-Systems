"""One query-independent score offset per document in a catalog snapshot."""
import numpy as np


def offsets(docs):
    if docs.ndim != 2 or not np.isfinite(docs).all():
        raise ValueError("Invalid catalog matrix")
    bias = np.zeros(len(docs), dtype="<f4")
    if len(docs) <= 10:
        return bias
    # Exclude only the same document. Identical items with different URIs
    # remain distinct neighbors. Never materialize the full Gram matrix.
    for offset in range(0, len(docs), 256):
        neighbors = docs[offset:offset+256] @ docs.T
        np.fill_diagonal(neighbors[:, offset:], -np.inf)
        neighbors.partition(-10, axis=1)
        bias[offset:offset+len(neighbors)] = neighbors[:, -10:].mean(axis=1)
    return 0.15 * bias
