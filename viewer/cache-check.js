// Fail-safe cache validation for Google Drive ZIP files.
// Guarantees stale versions are never served when a file is overwritten on Drive
// under the same fileId.

export function isDriveCacheValid(cachedMeta, remoteMeta, driveHint = '') {
  if (!cachedMeta || !remoteMeta) return false;

  const remoteEtag = String(remoteMeta.etag || '').trim();
  const remoteLastMod = String(remoteMeta.lastModified || '').trim();
  const remoteSize = Number(remoteMeta.remoteSize) || 0;

  // Fail-safe: require at least one concrete validator from Drive
  if (!remoteEtag && !remoteLastMod && remoteSize <= 0) {
    return false;
  }

  // If the Google Drive UI gave us a modified-time hint and it changed, invalidate immediately
  const normalizedHint = String(driveHint || '').trim();
  const cachedHint = String(cachedMeta.driveHint || '').trim();
  if (normalizedHint && cachedHint && normalizedHint !== cachedHint) {
    return false;
  }

  // Strong validators: if Drive provides ETag or Last-Modified, cached entry MUST match
  if (remoteEtag) {
    if (!cachedMeta.etag || String(cachedMeta.etag).trim() !== remoteEtag) {
      return false;
    }
  }

  if (remoteLastMod) {
    if (!cachedMeta.lastModified || String(cachedMeta.lastModified).trim() !== remoteLastMod) {
      return false;
    }
  }

  if (remoteSize > 0) {
    const cachedSize = Number(cachedMeta.size) || 0;
    if (cachedSize !== remoteSize) {
      return false;
    }
  }

  return true;
}
