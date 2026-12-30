const { get, head, put, BlobPreconditionFailedError } = require('@vercel/blob');
const path = 'study-n2/nam.json';

function comparableETag(value) {
  return (value || '').replace(/^W\//, '').replace(/^"|"$/g, '');
}

async function read(forWrite = false) {
  const item = await get(path, { access: 'private', useCache: false });
  if (!item) return { data: { stars: {}, progress: null, version: 0 } };
  const data = await new Response(item.stream).json();
  if (!forWrite) return { data, etag: item.blob.etag };

  // The download uses HTTP ETags, while the Blob API uses its metadata ETag.
  // Before overwriting, prove that both versions refer to the same content.
  const meta = await head(path);
  if (!meta.etag || comparableETag(meta.etag) !== comparableETag(item.blob.etag)) {
    return { retry: true };
  }
  return { data, etag: meta.etag };
}

async function write(data, etag) {
  try {
    await put(path, JSON.stringify(data), {
      access: 'private', addRandomSuffix: false, contentType: 'application/json',
      allowOverwrite: Boolean(etag), ifMatch: etag
    });
    return true;
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError || (!etag && /already exists/i.test(error.message))) return false;
    throw error;
  }
}

module.exports = { read, write };
