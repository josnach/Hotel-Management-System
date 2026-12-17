import { NextFunction, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { HttpError } from '../lib/http';

export const notFound = (_req: Request, res: Response) => res.status(404).json({ message: 'Not found' });

export const errorHandler = (err: unknown, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, details: err.details });
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') return res.status(409).json({ message: 'A record with these details already exists' });
    if (err.code === 'P2025') return res.status(404).json({ message: 'Record not found' });
    if (err.code === 'P2003') return res.status(409).json({ message: 'This record is in use and cannot be removed' });
  }
  const errorRecord = err && typeof err === 'object'
    ? err as Record<string, unknown>
    : {};

  const meta = errorRecord.meta && typeof errorRecord.meta === 'object'
    ? errorRecord.meta as Record<string, unknown>
    : {};

  const rawMessage = typeof errorRecord.message === 'string'
    ? errorRecord.message
    : String(err);

  const safeMessage = rawMessage
    .replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/gi, '[REDACTED]@')
    .replace(/(password|pwd|pass)\s*[:=]\s*([^\s,;]+)/gi, '=[REDACTED]')
    .replace(/(DATABASE_URL|DIRECT_URL)\s*[:=]\s*\S+/gi, '=[REDACTED]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');

  console.error('[API_ERROR]', {
    method: req.method,
    path: req.originalUrl.split('?')[0],
    name: typeof errorRecord.name === 'string' ? errorRecord.name : 'UnknownError',
    prismaCode: typeof errorRecord.errorCode === 'string'
      ? errorRecord.errorCode
      : typeof errorRecord.code === 'string' ? errorRecord.code : undefined,
    modelName: typeof meta.modelName === 'string' ? meta.modelName : undefined,
    clientVersion: typeof errorRecord.clientVersion === 'string'
      ? errorRecord.clientVersion
      : undefined,
    message: safeMessage,
  });
  res.status(500).json({ message: 'Something went wrong on our side' });
};
