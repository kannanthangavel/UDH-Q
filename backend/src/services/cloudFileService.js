const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db } = require('../db/database');
const { computeFileHash } = require('../utils/security');
const { activeUploadsDir, ensureDir } = require('../utils/storagePaths');

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function getS3Config() {
  const endpoint = process.env.CLOUD_STORAGE_ENDPOINT || '';
  const bucket = process.env.CLOUD_STORAGE_BUCKET || '';
  const accessKeyId = process.env.CLOUD_STORAGE_ACCESS_KEY || '';
  const secretAccessKey = process.env.CLOUD_STORAGE_SECRET_KEY || '';
  const region = process.env.CLOUD_STORAGE_REGION || 'auto';
  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return {
      configured: true,
      endpoint: endpoint.replace(/\/+$/, ''),
      bucket,
      accessKeyId,
      secretAccessKey,
      region
    };
  }
  return { configured: false };
}

function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || 'udqm-files';
  if (url && key) {
    return {
      configured: true,
      url: url.replace(/\/+$/, ''),
      key,
      bucket
    };
  }
  return { configured: false };
}

function buildS3Headers({ method, urlObj, contentType = 'application/octet-stream', payloadBuf, s3 }) {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(payloadBuf || Buffer.alloc(0));
  const host = urlObj.host;
  const canonicalUri = urlObj.pathname;
  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = `${method}\n${canonicalUri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const credentialScope = `${dateStamp}/${s3.region}/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n${sha256Hex(canonicalRequest)}`;
  const kDate = hmacSha256(`AWS4${s3.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, s3.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    Host: host,
    'Content-Type': contentType,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: `AWS4-HMAC-SHA256 Credential=${s3.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  };
}

async function uploadToExternalObjectStorage({ storageKey, buffer, mimeType }) {
  const s3 = getS3Config();
  if (s3.configured) {
    const objectUrl = new URL(`${s3.endpoint}/${s3.bucket}/${storageKey}`);
    const headers = buildS3Headers({
      method: 'PUT',
      urlObj: objectUrl,
      contentType: mimeType,
      payloadBuf: buffer,
      s3
    });
    const res = await fetch(objectUrl.toString(), { method: 'PUT', headers, body: buffer });
    if (!res.ok) {
      throw new Error(`Cloud object storage upload failed (${res.status})`);
    }
    return { provider: 's3_r2', externalKey: storageKey };
  }

  const supa = getSupabaseConfig();
  if (supa.configured) {
    const url = `${supa.url}/storage/v1/object/${encodeURIComponent(supa.bucket)}/${storageKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${supa.key}`,
        'Content-Type': mimeType,
        'x-upsert': 'true'
      },
      body: buffer
    });
    if (!res.ok) {
      throw new Error(`Supabase storage upload failed (${res.status})`);
    }
    return { provider: 'supabase', externalKey: storageKey };
  }

  return null;
}

async function downloadFromExternalObjectStorage(provider, storageKey) {
  if (provider === 's3_r2') {
    const s3 = getS3Config();
    if (!s3.configured) return null;
    const objectUrl = new URL(`${s3.endpoint}/${s3.bucket}/${storageKey}`);
    const headers = buildS3Headers({
      method: 'GET',
      urlObj: objectUrl,
      contentType: 'application/octet-stream',
      payloadBuf: Buffer.alloc(0),
      s3
    });
    const res = await fetch(objectUrl.toString(), { method: 'GET', headers });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  }

  if (provider === 'supabase') {
    const supa = getSupabaseConfig();
    if (!supa.configured) return null;
    const url = `${supa.url}/storage/v1/object/${encodeURIComponent(supa.bucket)}/${storageKey}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${supa.key}` }
    });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  }

  return null;
}

function getStorageBackendInfo() {
  if (getS3Config().configured) return { mode: 's3_r2', persistent: true, label: 'Cloudflare R2 / S3 Object Storage' };
  if (getSupabaseConfig().configured) return { mode: 'supabase', persistent: true, label: 'Supabase Object Storage' };
  const hasPersistentDisk = Boolean(process.env.STORAGE_DIR || process.env.DATABASE_PATH);
  return {
    mode: 'database_blob',
    persistent: hasPersistentDisk || process.env.NODE_ENV !== 'production',
    label: hasPersistentDisk
      ? 'Central Database + Mounted Persistent Disk'
      : 'Central Database Storage (Warning: mount persistent disk or configure S3/R2 on Render Free Tier)'
  };
}

/**
 * Stores uploaded binary file persistently (external object storage when configured,
 * otherwise inside central SQLite file_objects + optional local disk mirror).
 */
async function storeUploadedFile({ userId, category, buffer, originalFilename, mimeType = 'application/octet-stream', version = 1 }) {
  if (!userId) throw new Error('Authenticated userId is required for cloud file storage');
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Uploaded file buffer is empty');

  const safeBase = path.basename(originalFilename || 'upload.bin').replace(/[^A-Za-z0-9._-]+/g, '_');
  const storageKey = `u${userId}/${category}/${Date.now()}_${crypto.randomBytes(6).toString('hex')}_${safeBase}`;
  const fileHash = computeFileHash(buffer);

  let storageProvider = 'database_blob';
  let storeBlobInDb = true;

  const external = await uploadToExternalObjectStorage({ storageKey, buffer, mimeType });
  if (external) {
    storageProvider = external.provider;
    storeBlobInDb = false;
  } else {
    // Also mirror to activeUploadsDir when writable for fast disk access,
    // while keeping authoritative content_blob inside DB so restarts never lose it.
    try {
      const targetPath = path.join(activeUploadsDir, 'cloud', storageKey);
      ensureDir(path.dirname(targetPath));
      fs.writeFileSync(targetPath, buffer);
    } catch {}
  }

  const info = db.prepare(`
    INSERT INTO file_objects (
      user_id, category, original_filename, storage_key, storage_provider,
      mime_type, file_size, file_hash, version, status, content_blob
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'stored', ?)
  `).run(
    userId,
    category,
    String(originalFilename || safeBase),
    storageKey,
    storageProvider,
    mimeType,
    buffer.length,
    fileHash,
    version,
    storeBlobInDb ? buffer : null
  );

  return db.prepare(`
    SELECT id, user_id, category, original_filename, storage_key, storage_provider,
           mime_type, file_size, file_hash, version, status, created_at, updated_at
    FROM file_objects WHERE id = ?
  `).get(info.lastInsertRowid);
}

async function readStoredFile(fileId, userId) {
  const row = db.prepare(`
    SELECT * FROM file_objects
    WHERE id = ? AND user_id = ? AND status != 'deleted'
  `).get(fileId, userId);

  if (!row) return null;

  if (row.storage_provider === 's3_r2' || row.storage_provider === 'supabase') {
    const externalBuf = await downloadFromExternalObjectStorage(row.storage_provider, row.storage_key);
    if (externalBuf) {
      return { meta: row, buffer: externalBuf };
    }
  }

  if (row.content_blob) {
    return { meta: row, buffer: Buffer.from(row.content_blob) };
  }

  const diskCandidate = path.join(activeUploadsDir, 'cloud', row.storage_key);
  if (fs.existsSync(diskCandidate)) {
    return { meta: row, buffer: fs.readFileSync(diskCandidate) };
  }

  return null;
}

function softDeleteStoredFile(fileId, userId) {
  if (!fileId || !userId) return;
  db.prepare(`
    UPDATE file_objects
    SET status = 'deleted', content_blob = NULL, updated_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(fileId, userId);
}

module.exports = {
  getStorageBackendInfo,
  storeUploadedFile,
  readStoredFile,
  softDeleteStoredFile
};
