import { Router, RequestHandler } from 'express';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { auditAction } from './audit';

export const ordinaryOnly: RequestHandler = (req, res, next) => {
  if ((req as AuthenticatedRequest).imposter) {
    return res.status(403).json({ success: false, message: 'Outside the selected team session.' });
  }
  next();
};

// Keep the usual member behavior. Background tracking in a support tab is a no-op.
export const passive: RequestHandler = (req, res, next) => {
  if ((req as AuthenticatedRequest).imposter) return res.json({ success: true, payload: null });
  next();
};

/**
 * Register a feature's Team operations once for ordinary and support sessions.
 * Mount after common authentication, before any ordinary-only routes. Express
 * matches the method and path. A support request that falls through stops here.
 * Feature handlers own resource authorization. Writes are audited after their
 * guards and before the final handler. See ACCESS.md for examples.
 */
export function teamRoutes(router: Router) {
  const shared = Router({ mergeParams: true });
  router.use(shared, ordinaryOnly);

  const write = (method: 'post' | 'put' | 'patch' | 'delete') =>
    (path: string, ...handlers: [RequestHandler, ...RequestHandler[]]) => {
      const handler = handlers.pop()!;
      shared[method](path, ...handlers, auditAction, handler);
    };

  return {
    use: shared.use.bind(shared),
    get: shared.get.bind(shared),
    post: write('post'),
    put: write('put'),
    patch: write('patch'),
    delete: write('delete'),
  };
}
