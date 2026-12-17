import { Router, type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import path from 'node:path';

import { prisma } from '../lib/prisma';
import { HttpError } from '../lib/http';
import {
  deleteStoredDocument,
  openStoredDocument,
  setPrivateDocumentDownloadHeaders,
  storeDocument,
  validateDocumentSignature,
} from '../lib/documentStorage';

export const documentsRouter = Router();

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const ALLOWED_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 1,
  },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const expectedMimeType = ALLOWED_TYPES[extension];

    if (!expectedMimeType || file.mimetype !== expectedMimeType) {
      callback(
        new HttpError(
          400,
          'Only PDF, JPEG, and PNG documents are allowed',
        ),
      );
      return;
    }

    callback(null, true);
  },
});

const ALLOWED_CATEGORIES = [
  'GUEST_ID',
  'PASSPORT',
  'SIGNED_AGREEMENT',
  'CONTRACT',
  'OTHER',
] as const;

type DocumentCategory = (typeof ALLOWED_CATEGORIES)[number];

function canManageDocuments(role: string): boolean {
  return role === 'ADMIN' || role === 'MANAGER';
}

function canUseDocuments(role: string): boolean {
  return (
    role === 'ADMIN' ||
    role === 'MANAGER' ||
    role === 'RECEPTIONIST'
  );
}

function requireDocumentAccess(req: Request): void {
  const user = (req as Request & {
    user?: { id?: string; role?: string };
  }).user;

  if (!user?.id || !user?.role) {
    throw new HttpError(401, 'Authentication required');
  }

  if (!canUseDocuments(user.role)) {
    throw new HttpError(403, 'You cannot access guest documents');
  }
}

/**
 * Authorization middleware must run before Multer.
 * This prevents unauthorized requests from writing uploaded files.
 */
function documentAccessMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  try {
    requireDocumentAccess(req);
    next();
  } catch (error) {
    next(error);
  }
}

documentsRouter.get('/', async (req, res, next) => {
  try {
    requireDocumentAccess(req);

    const guestId =
      typeof req.query.guestId === 'string'
        ? req.query.guestId.trim()
        : '';

    if (!guestId) {
      throw new HttpError(400, 'guestId is required');
    }

    const documents = await prisma.guestDocument.findMany({
      where: { guestId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        guestId: true,
        uploadedById: true,
        category: true,
        originalName: true,
        mimeType: true,
        sizeBytes: true,
        notes: true,
        createdAt: true,
        uploadedBy: {
          select: { id: true, fullName: true, username: true },
        },
      },
    });

    res.json({ documents });
  } catch (error) {
    next(error);
  }
});

documentsRouter.post(
  '/',
  documentAccessMiddleware,
  upload.single('file'),
  async (req, res, next) => {
    let storageKey: string | null = null;

    try {
      // Authorization has already completed before Multer processes the file.
      const user = (req as Request & {
        user: { id: string; role: string };
      }).user;

      const file = req.file;

      if (!file) {
        throw new HttpError(400, 'Select a document to upload');
      }

      const extension = path.extname(file.originalname).toLowerCase();
      const expectedMimeType = ALLOWED_TYPES[extension];

      if (
        !expectedMimeType ||
        file.mimetype !== expectedMimeType ||
        !validateDocumentSignature(file.buffer, expectedMimeType)
      ) {
        throw new HttpError(
          400,
          'The uploaded file content does not match an allowed document type',
        );
      }

      const guestId =
        typeof req.body.guestId === 'string'
          ? req.body.guestId.trim()
          : '';

      const category =
        typeof req.body.category === 'string'
          ? req.body.category.trim()
          : '';

      const notes =
        typeof req.body.notes === 'string'
          ? req.body.notes.trim()
          : '';

      if (!guestId) {
        throw new HttpError(400, 'guestId is required');
      }

      if (
        !ALLOWED_CATEGORIES.includes(category as DocumentCategory)
      ) {
        throw new HttpError(400, 'Invalid document category');
      }

      if (notes.length > 1000) {
        throw new HttpError(400, 'Notes cannot exceed 1000 characters');
      }

      const guest = await prisma.guest.findUnique({
        where: { id: guestId },
        select: { id: true },
      });

      if (!guest) {
        throw new HttpError(404, 'Guest not found');
      }

      storageKey = await storeDocument(
        file.buffer,
        extension,
        expectedMimeType,
      );

      try {
        const document = await prisma.guestDocument.create({
          data: {
            guestId,
            uploadedById: user.id,
            category: category as DocumentCategory,
            originalName: path.basename(file.originalname).slice(0, 255),
            storageKey,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            notes: notes || null,
          },
          select: {
            id: true,
            guestId: true,
            uploadedById: true,
            category: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true,
            notes: true,
            createdAt: true,
          },
        });

        storageKey = null;
        res.status(201).json({ document });
      } catch (error) {
        throw error;
      }
    } catch (error) {
      if (storageKey) {
        await deleteStoredDocument(storageKey).catch(() => {
          console.error('Guest document storage cleanup failed.');
        });
      }
      next(error);
    }
  },
);

// ───────────── Purchase-order supporting documents ─────────────

function requirePurchaseOrderDocumentAccess(
  req: Request,
): { id: string; role: string } {
  const user = (req as Request & {
    user?: { id?: string; role?: string };
  }).user;

  if (!user?.id || !user?.role) {
    throw new HttpError(401, 'Authentication required');
  }

  if (!['ADMIN', 'MANAGER', 'ACCOUNTANT'].includes(user.role)) {
    throw new HttpError(
      403,
      'Only an accountant, administrator or manager can access purchase-order documents',
    );
  }

  return { id: user.id, role: user.role };
}

function purchaseOrderDocumentAccessMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  try {
    requirePurchaseOrderDocumentAccess(req);
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Check the PO before Multer writes an uploaded file.
 * The PO state is checked again after upload before metadata is created.
 */
function purchaseOrderDocumentUploadMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  void (async () => {
    try {
      requirePurchaseOrderDocumentAccess(req);

      const po = await prisma.purchaseOrder.findUnique({
        where: { id: req.params.poId },
        select: {
          id: true,
          status: true,
          vatTreatment: true,
        },
      });

      if (!po) {
        throw new HttpError(404, 'Purchase order not found');
      }

      if (
        po.status === 'RECEIVED' ||
        po.status === 'PARTIALLY_RECEIVED' ||
        po.status === 'CANCELLED' ||
        po.vatTreatment !== 'PENDING_REVIEW'
      ) {
        throw new HttpError(
          409,
          'Supporting documents cannot be added after VAT review, receipt or cancellation.',
        );
      }

      next();
    } catch (error) {
      next(error);
    }
  })();
}

// List supporting documents for a purchase order.
documentsRouter.get(
  '/purchase-orders/:poId',
  purchaseOrderDocumentAccessMiddleware,
  async (req, res, next) => {
    try {
      const po = await prisma.purchaseOrder.findUnique({
        where: { id: req.params.poId },
        select: { id: true },
      });

      if (!po) {
        throw new HttpError(404, 'Purchase order not found');
      }

      const documents = await prisma.purchaseOrderDocument.findMany({
        where: { poId: po.id },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          poId: true,
          uploadedById: true,
          originalName: true,
          mimeType: true,
          sizeBytes: true,
          createdAt: true,
          uploadedBy: {
            select: {
              id: true,
              fullName: true,
              username: true,
            },
          },
        },
      });

      res.json({ documents });
    } catch (error) {
      next(error);
    }
  },
);

// Upload a supporting VAT document.
documentsRouter.post(
  '/purchase-orders/:poId',
  purchaseOrderDocumentUploadMiddleware,
  upload.single('file'),
  async (req, res, next) => {
    const file = req.file;
    let storageKey: string | null = null;

    try {
      const user = requirePurchaseOrderDocumentAccess(req);

      if (!file) {
        throw new HttpError(400, 'Select a document to upload');
      }

      const extension = path.extname(file.originalname).toLowerCase();
      const expectedMimeType = ALLOWED_TYPES[extension];

      if (
        !expectedMimeType ||
        file.mimetype !== expectedMimeType ||
        !(await validateDocumentSignature(file.buffer, expectedMimeType))
      ) {
        throw new HttpError(
          400,
          'The uploaded file content does not match an allowed document type',
        );
      }

      const storedStorageKey = await storeDocument(file.buffer, extension, expectedMimeType);
      storageKey = storedStorageKey;

      const document = await prisma.$transaction(async (tx) => {
        // Recheck PO state after Multer has finished writing the file.
        // Serialize this operation against VAT review, receipt and document changes.
      await tx.$queryRaw`
        SELECT "id"
        FROM "PurchaseOrder"
        WHERE "id" = ${req.params.poId}
        FOR UPDATE
      `;

      const po = await tx.purchaseOrder.findUnique({
          where: { id: req.params.poId },
          select: {
            id: true,
            status: true,
            vatTreatment: true,
          },
        });

        if (!po) {
          throw new HttpError(404, 'Purchase order not found');
        }

        if (
          po.status === 'RECEIVED' ||
        po.status === 'PARTIALLY_RECEIVED' ||
          po.status === 'CANCELLED' ||
          po.vatTreatment !== 'PENDING_REVIEW'
        ) {
          throw new HttpError(
            409,
            'The purchase order was reviewed, received or cancelled while the document was uploading.',
          );
        }

        return tx.purchaseOrderDocument.create({
          data: {
            poId: po.id,
            uploadedById: user.id,
            originalName: path.basename(file.originalname).slice(0, 255),
            storageKey: storedStorageKey,
            mimeType: file.mimetype,
            sizeBytes: file.size,
          },
          select: {
            id: true,
            poId: true,
            uploadedById: true,
            originalName: true,
            mimeType: true,
            sizeBytes: true,
            createdAt: true,
          },
        });
      });

      storageKey = null;
      res.status(201).json({ document });
    } catch (error) {
      if (storageKey) {
        await deleteStoredDocument(storageKey).catch(() => {
          console.error('Purchase-order document storage cleanup failed.');
        });
      }

      next(error);
    }
  },
);

// Download a purchase-order supporting document.
documentsRouter.get(
  '/purchase-orders/:poId/:documentId/download',
  purchaseOrderDocumentAccessMiddleware,
  async (req, res, next) => {
    try {
      const document = await prisma.purchaseOrderDocument.findFirst({
        where: {
          id: req.params.documentId,
          poId: req.params.poId,
        },
        select: {
          id: true,
          storageKey: true,
          originalName: true,
        },
      });

      if (!document) {
        throw new HttpError(404, 'Purchase-order document not found');
      }

      setPrivateDocumentDownloadHeaders(res, document.originalName);

      const stream = await openStoredDocument(document.storageKey);
      stream.on('error', (error) => {
        if (!res.headersSent) {
          next(error);
        } else {
          res.destroy(error);
        }
      });
      stream.pipe(res);
    } catch (error) {
      next(error);
    }
  },
);

// Only administrators and managers may delete PO evidence.
// Deletion is locked once VAT has been reviewed or the PO is closed.
documentsRouter.delete(
  '/purchase-orders/:poId/:documentId',
  purchaseOrderDocumentAccessMiddleware,
  async (req, res, next) => {
    try {
      const user = requirePurchaseOrderDocumentAccess(req);

      if (user.role !== 'ADMIN' && user.role !== 'MANAGER') {
        throw new HttpError(
          403,
          'Only an administrator or manager can delete purchase-order documents',
        );
      }

      const document = await prisma.$transaction(async (tx) => {
        // Serialize this operation against VAT review, receipt and document changes.
      await tx.$queryRaw`
        SELECT "id"
        FROM "PurchaseOrder"
        WHERE "id" = ${req.params.poId}
        FOR UPDATE
      `;

      const po = await tx.purchaseOrder.findUnique({
          where: { id: req.params.poId },
          select: {
            id: true,
            status: true,
            vatTreatment: true,
          },
        });

        if (!po) {
          throw new HttpError(404, 'Purchase order not found');
        }

        if (
          po.status === 'RECEIVED' ||
        po.status === 'PARTIALLY_RECEIVED' ||
          po.status === 'CANCELLED' ||
          po.vatTreatment !== 'PENDING_REVIEW'
        ) {
          throw new HttpError(
            409,
            'Supporting evidence cannot be deleted after VAT review, receipt or cancellation.',
          );
        }

        const existing = await tx.purchaseOrderDocument.findFirst({
          where: {
            id: req.params.documentId,
            poId: po.id,
          },
          select: {
            id: true,
            storageKey: true,
          },
        });

        if (!existing) {
          throw new HttpError(404, 'Purchase-order document not found');
        }

        await tx.purchaseOrderDocument.delete({
          where: { id: existing.id },
        });

        return existing;
      });

      await deleteStoredDocument(document.storageKey).catch(() => {
        console.error('Purchase-order document storage cleanup failed.');
      });

      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  },
);

documentsRouter.get('/:id/download', async (req, res, next) => {
  try {
    requireDocumentAccess(req);

    const document = await prisma.guestDocument.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        storageKey: true,
        originalName: true,
        mimeType: true,
      },
    });

    if (!document) {
      throw new HttpError(404, 'Document not found');
    }

    setPrivateDocumentDownloadHeaders(res, document.originalName);

    const stream = await openStoredDocument(document.storageKey);
    stream.on('error', (error) => {
      if (!res.headersSent) {
        next(error);
      } else {
        res.destroy(error);
      }
    });
    stream.pipe(res);
  } catch (error) {
    next(error);
  }
});

documentsRouter.delete('/:id', async (req, res, next) => {
  try {
    requireDocumentAccess(req);

    const user = (req as Request & {
      user: { id: string; role: string };
    }).user;

    if (!canManageDocuments(user.role)) {
      throw new HttpError(
        403,
        'Only an administrator or manager can delete documents',
      );
    }

    const document = await prisma.guestDocument.findUnique({
      where: { id: req.params.id },
      select: { id: true, storageKey: true },
    });

    if (!document) {
      throw new HttpError(404, 'Document not found');
    }

    // Remove the metadata first. If deleting the file fails, the private
    // storage directory can be reconciled without exposing the file publicly.
    await prisma.guestDocument.delete({
      where: { id: document.id },
    });

    await deleteStoredDocument(document.storageKey).catch(() => {
      console.error('Private document storage cleanup failed.');
    });

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});
