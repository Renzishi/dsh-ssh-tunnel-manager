/** Small shared helpers for the tunnel manager. */

export function describeError(err) {
  if (!err) return 'unknown error'
  if (typeof err === 'string') return err
  return err.message || String(err)
}

export function tryDestroy(stream) {
  try {
    if (stream && typeof stream.destroy === 'function') stream.destroy()
  } catch {
    /* already gone */
  }
}

/**
 * Pipe two duplex streams in both directions with symmetric cleanup.
 * Half-close is propagated with end(); either side closing destroys both.
 */
export function pipeBoth(a, b) {
  const cleanup = () => {
    tryDestroy(a)
    tryDestroy(b)
  }
  a.on('error', cleanup)
  b.on('error', cleanup)
  a.on('close', cleanup)
  b.on('close', cleanup)
  a.on('end', () => {
    try {
      if (b && typeof b.end === 'function') b.end()
    } catch {
      /* ignore */
    }
  })
  b.on('end', () => {
    try {
      if (a && typeof a.end === 'function') a.end()
    } catch {
      /* ignore */
    }
  })
  try {
    a.pipe(b)
    b.pipe(a)
  } catch {
    cleanup()
  }
}