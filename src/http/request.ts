import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { badRequest } from '../util/errors.js';

/** Forwards rejected promises from async handlers to the error middleware. */
export function route(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

export function param(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || value.length === 0) {
    throw badRequest(`Path parameter "${name}" is required`);
  }
  return value;
}
