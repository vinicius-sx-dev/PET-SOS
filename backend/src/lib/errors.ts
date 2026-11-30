import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  void _next;
  const requestId = req.header('x-request-id') ?? crypto.randomUUID();
  if (error instanceof ZodError) {
    res.status(422).json({ code: 'VALIDATION_ERROR', message: 'Confira os campos informados.', details: error.issues.map(({ path, message }) => ({ path, message })), requestId });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ code: error.code, message: error.message, requestId });
    return;
  }
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') {
    res.status(409).json({ code: 'ALREADY_EXISTS', message: 'Já existe um registro com esses dados.', requestId });
    return;
  }
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034') {
    res.status(409).json({ code: 'TRANSACTION_CONFLICT', message: 'A operação concorreu com outra alteração. Atualize os dados e tente novamente.', requestId });
    return;
  }
  console.error(JSON.stringify({ level: 'error', requestId, name: error instanceof Error ? error.name : 'UnknownError' }));
  res.status(500).json({ code: 'INTERNAL_ERROR', message: 'Não foi possível concluir a operação.', requestId });
};
