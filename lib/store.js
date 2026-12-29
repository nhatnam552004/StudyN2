const { get, put, BlobPreconditionFailedError } = require('@vercel/blob');
const path = 'study-n2/nam.json';

async function read() {
  const item = await get(path, { access: 'private', useCache: false });
  if (!item) return { data: { stars: {}, progress: null, version: 0 } };
  return { data: await new Response(item.stream).json(), etag: item.blob.etag };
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
