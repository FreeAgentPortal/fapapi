import express from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { listArchive, readArchive } from '../handlers/DeletedConversationArchive';
import Admin from '../../profiles/admin/model/AdminModel';
import type { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import type { Request, Response, NextFunction } from 'express';
import { AuthMiddleware } from '../../../middleware/AuthMiddleware';
import { ConversationService } from '../services/Conversation.service';

const router = express.Router();

const service = new ConversationService();

const canRead = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
  const actor = (req as AuthenticatedRequest).user;
  if (!actor?._id || !actor.permissions?.includes('communication.read') ||
      !await Admin.exists({ user: actor._id, permissions: 'communication.read' })) {
    return res.status(403).json({ message: 'Archive access requires communication permission.' });
  }
  next();
});
router.get('/archive', canRead, asyncHandler(async (req: Request, res: Response) => {
  const page = Math.max(1, Math.min(1000000, Math.floor(Number(req.query.page)) || 1));
  res.json({ success: true, ...await listArchive(page) });
}));
router.get('/archive/:id', canRead, asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, payload: await readArchive(req.params.id) });
}));

router.use(AuthMiddleware.authorizeRoles(['*', 'admin', 'developer', 'communication.read']) as any);
router.route('/').get(service.getResources);
router.route('/:id').get(service.getResource).put(AuthMiddleware.authorizeRoles(['*', 'admin', 'developer']) as any, service.updateResource);

export default router;
