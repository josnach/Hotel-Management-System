import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { v2 as cloudinary } from 'cloudinary';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { get as httpsGet } from 'node:https';
import path from 'node:path';
import type { Response } from 'express';
import type { Readable } from 'node:stream';

import { config } from '../config';
import { HttpError } from './http';

const STORAGE_DIR = path.resolve(
  process.env.HMS_DOCUMENT_STORAGE_DIR ??
    path.join(process.cwd(), config.documentStorage.localStorageDir),
);

if (config.documentStorage.cloudinaryEnabled) {
  cloudinary.config({
    cloud_name: config.documentStorage.cloudinaryCloudName,
    api_key: config.documentStorage.cloudinaryApiKey,
    api_secret: config.documentStorage.cloudinaryApiSecret,
    secure: true,
  });
}

const r2 = config.documentStorage.r2Enabled
  ? new S3Client({
      region: config.documentStorage.r2Region,
      endpoint: config.documentStorage.r2Endpoint,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.documentStorage.r2AccessKeyId,
        secretAccessKey: config.documentStorage.r2SecretAccessKey,
      },
    })
  : null;

const BUCKET = config.documentStorage.r2BucketName;

function safeLocalPath(storageKey: string): string {
  const validKey =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(pdf|jpg|jpeg|png)$/i;

  if (
    path.basename(storageKey) !== storageKey ||
    !validKey.test(storageKey)
  ) {
    throw new HttpError(400, 'Invalid document storage key');
  }

  return path.join(STORAGE_DIR, storageKey);
}

function safeR2ObjectKey(storageKey: string): string {
  const match =
    /^r2:(documents\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:pdf|jpg|jpeg|png))$/i.exec(
      storageKey,
    );

  if (!match) {
    throw new HttpError(400, 'Invalid document storage key');
  }

  return match[1];
}

function safeCloudinaryPublicId(storageKey: string): string {
  const match =
    /^cloudinary:(documents\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:pdf|jpg|jpeg|png))$/i.exec(
      storageKey,
    );

  if (!match) {
    throw new HttpError(400, 'Invalid document storage key');
  }

  return match[1];
}

export function validateDocumentSignature(
  buffer: Buffer,
  expectedMimeType: string,
): boolean {
  if (expectedMimeType === 'application/pdf') {
    return buffer.length >= 5 && buffer.subarray(0, 5).toString() === '%PDF-';
  }

  if (expectedMimeType === 'image/jpeg') {
    return (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    );
  }

  if (expectedMimeType === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      )
    );
  }

  return false;
}

async function uploadToCloudinary(
  buffer: Buffer,
  publicId: string,
  mimeType: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const upload = cloudinary.uploader.upload_stream(
      {
        resource_type: 'raw',
        type: 'authenticated',
        public_id: publicId,
        overwrite: false,
        invalidate: true,
        context: {
          mime_type: mimeType,
        },
      },
      (error, result) => {
        if (error) {
          reject(error);
          return;
        }

        if (!result?.public_id) {
          reject(new Error('Cloudinary did not confirm the document upload'));
          return;
        }

        resolve();
      },
    );

    upload.on('error', reject);
    upload.end(buffer);
  });
}

export async function storeDocument(
  buffer: Buffer,
  extension: string,
  mimeType: string,
): Promise<string> {
  if (!['.pdf', '.jpg', '.jpeg', '.png'].includes(extension)) {
    throw new HttpError(400, 'Unsupported document extension');
  }

  const id = randomUUID();

  if (config.documentStorage.cloudinaryEnabled) {
    const publicId = `documents/${id}${extension}`;

    await uploadToCloudinary(buffer, publicId, mimeType);

    return `cloudinary:${publicId}`;
  }

  if (r2) {
    const objectKey = `documents/${id}${extension}`;

    await r2.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: objectKey,
        Body: buffer,
        ContentLength: buffer.length,
        ContentType: mimeType,
      }),
    );

    return `r2:${objectKey}`;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new HttpError(503, 'Cloud document storage is not configured');
  }

  const storageKey = `${id}${extension}`;
  await mkdir(STORAGE_DIR, { recursive: true });
  await writeFile(safeLocalPath(storageKey), buffer, { flag: 'wx' });

  return storageKey;
}

async function openCloudinaryDocument(
  storageKey: string,
): Promise<Readable> {
  if (!config.documentStorage.cloudinaryEnabled) {
    throw new HttpError(503, 'Cloudinary document storage is not configured');
  }

  const publicId = safeCloudinaryPublicId(storageKey);

  const format = path.extname(publicId).slice(1).toLowerCase();

  const downloadUrl = cloudinary.utils.private_download_url(
    publicId,
    format,
    {
      resource_type: 'raw',
      type: 'authenticated',
      expires_at: Math.floor(Date.now() / 1000) + 120,
      attachment: true,
    },
  );

  return new Promise<Readable>((resolve, reject) => {
    const request = httpsGet(downloadUrl, (response) => {
      const statusCode = response.statusCode ?? 0;

      if (statusCode < 200 || statusCode >= 300) {
        response.resume();

        reject(
          new HttpError(
            statusCode === 404 ? 404 : 502,
            statusCode === 404
              ? 'Stored document was not found'
              : 'Unable to retrieve the stored document',
          ),
        );

        return;
      }

      resolve(response);
    });

    request.on('error', reject);
  });
}

export async function openStoredDocument(
  storageKey: string,
): Promise<Readable> {
  if (storageKey.startsWith('cloudinary:')) {
    return openCloudinaryDocument(storageKey);
  }

  if (storageKey.startsWith('r2:')) {
    if (!r2) {
      throw new HttpError(503, 'Cloud document storage is not configured');
    }

    const objectKey = safeR2ObjectKey(storageKey);
    const result = await r2.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: objectKey }),
    );

    if (!result.Body) {
      throw new HttpError(404, 'Stored document was not found');
    }

    return result.Body as Readable;
  }

  return createReadStream(safeLocalPath(storageKey));
}

export async function deleteStoredDocument(
  storageKey: string,
): Promise<void> {
  if (storageKey.startsWith('cloudinary:')) {
    if (!config.documentStorage.cloudinaryEnabled) {
      throw new Error('Cloudinary document storage is not configured');
    }

    const publicId = safeCloudinaryPublicId(storageKey);

    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: 'raw',
      type: 'authenticated',
      invalidate: true,
    });

    if (!['ok', 'not found'].includes(result?.result)) {
      throw new Error('Cloudinary did not confirm document deletion');
    }

    return;
  }

  if (storageKey.startsWith('r2:')) {
    if (!r2) {
      throw new Error('Cloud document storage is not configured');
    }

    await r2.send(
      new DeleteObjectCommand({
        Bucket: BUCKET,
        Key: safeR2ObjectKey(storageKey),
      }),
    );

    return;
  }

  await unlink(safeLocalPath(storageKey));
}

export function setPrivateDocumentDownloadHeaders(
  res: Response,
  originalName: string,
): void {
  const safeName = path.basename(originalName)
    .replace(/[\r\n"]/g, '_')
    .slice(0, 255);

  const fallbackName = safeName.replace(/[^\x20-\x7e]/g, '_');

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
  );
}