import { NextFunction, Response } from 'express';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import asyncHandler from '../../../middleware/asyncHandler';
import { CRUDService } from '../../../utils/baseCRUD';
import { adminVisible, ConversationModel, openThread } from '../models/Conversation';
import { MessageModel } from '../models/Message';
import { MessageCRUDHandler } from '../handlers/MessageCRUD.handler';

export class MessageService extends CRUDService {
  // This legacy URL also handles admin edits. Never forward participant input
  // to the generic update handler, even when it includes a read flag.
  public readReceipt = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (req.body?.read !== true || Object.keys(req.body).length !== 1) return next();
    const recipients = ['team', 'agent', 'athlete']
      .filter(role => req.user.profileRefs[role])
      .map(role => ({ 'receiver.role': role, 'receiver.profile': req.user.profileRefs[role] }));
    if (!recipients.length) return res.sendStatus(403);
    const filter = { _id: req.params.id, $or: recipients, ...adminVisible };
    const message = await MessageModel.findOne(filter).select('conversation').lean();
    if (!message) return res.sendStatus(404);
    if (!await ConversationModel.exists({ _id: message.conversation, ...adminVisible, ...openThread })) {
      return res.status(403).json({ message: 'This conversation is read-only.' });
    }
    await MessageModel.updateOne(filter, { $set: { read: true } });
    return res.json({ success: true });
  });

  constructor() {
    super(MessageCRUDHandler);

    this.queryKeys = ['participants.team', 'participants.athlete', 'participants.agent'];
  }
}
