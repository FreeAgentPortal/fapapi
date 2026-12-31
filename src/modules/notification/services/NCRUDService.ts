import Notification from '../model/Notification';
import { Types } from 'mongoose';
import { NextFunction, Response } from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { CRUDService, PaginationOptions } from '../../../utils/baseCRUD';
import { allowsNotification } from './NotificationPreferences.service';
import { moderationAlerts } from './ModerationNotifications.service';
import { MessageModel } from '../../messaging/models/Message';
import { playerNotificationPath } from '../utils/playerNotificationPath';
import { NCRUDHandler } from '../handler/NCRUDHandler';

const signingAlerts = {
  admin: ['signing.submitted'],
  athlete: ['signing.athlete.approved', 'signing.athlete.rejected'],
  team: ['signing.team.approved', 'signing.team.rejected'],
};
const allSigningAlerts = Object.values(signingAlerts).flat();
const ordinaryAlerts = { notificationType: { $nin: [...allSigningAlerts, ...moderationAlerts] } };

function inboxRecipients(req: AuthenticatedRequest) {
  return [req.user._id, ...Object.values(req.user.profileRefs ?? {})]
    .filter((value): value is string => Boolean(value && Types.ObjectId.isValid(value)))
    .map(value => new Types.ObjectId(value));
}

export class NCRUDService extends CRUDService {
  protected resourceScope(req: AuthenticatedRequest) {
    if (req.imposter) return { userTo: new Types.ObjectId(req.imposter.teamId), ...ordinaryAlerts };
    const role = req.headers['x-service-name'];
    const inbox = role === 'admin'
      ? { userTo: { $in: inboxRecipients(req) }, ...ordinaryAlerts }
      : ordinaryAlerts;
    const personal: string[] = [];
    // A moderation notice belongs to the account, even in a shared team inbox.
    // Clients can mark it read but cannot rewrite or forward it.
    const editing = req.params.id && (req.method === 'PUT' || req.method === 'POST');
    if (!editing || (typeof req.body?.opened === 'boolean' && Object.keys(req.body).length === 1)) {
      personal.push(...moderationAlerts);
    }
    // A linked profile must not read or dismiss another portal's signing alerts.
    if (role === 'athlete' || role === 'team' || (role === 'admin' && req.user.permissions?.includes('admin'))) {
      personal.push(...signingAlerts[role]);
    }
    return { $or: [inbox, { userTo: new Types.ObjectId(req.user._id), notificationType: { $in: personal } }] };
  }
  protected scopedFilters = ['opened', 'userTo', 'userFrom', 'notificationType', 'entityId', 'createdAt', 'updatedAt', '_id'];

  protected async beforeFetchAll(options: PaginationOptions) {
    options.filters.push({ reminderOnly: { $ne: true } });
  }

  // The player bell stores message IDs for reminder deduplication. Resolve the
  // conversation in one batch, including notifications created before deep links.
  public playerInbox = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (req.imposter || req.headers['x-service-name'] !== 'athlete') return next();
    const profileId = req.user.profileRefs?.athlete;
    const recipients = inboxRecipients(req);
    const page = Math.max(1, Math.floor(Number(req.query.pageNumber) || 1));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.pageLimit) || 10)));
    const [result] = await (this.handler as NCRUDHandler).fetchAll({
      filters: [{ userTo: { $in: recipients }, reminderOnly: { $ne: true } }, this.resourceScope(req)],
      query: [],
      page,
      limit,
      sort: { createdAt: -1, _id: -1 },
    });
    const ids = result.entries
      .filter((item) => item.notificationType === 'message')
      .map((item) => item.entityId)
      .filter(Boolean);
    const messages =
      ids.length && profileId
        ? await MessageModel.find({
            _id: { $in: ids },
            'receiver.role': 'athlete',
            'receiver.profile': profileId,
            status: 'active',
          })
            .select('conversation')
            .lean()
        : [];
    const conversations = new Map(messages.map((message) => [String(message._id), message.conversation]));
    const payload = result.entries.map((item) => ({
      ...item,
      playerPath: playerNotificationPath(item.notificationType, {
        entityId: item.entityId,
        conversationId: conversations.get(String(item.entityId)),
        eventId: item.dedupeKey?.match(/^(?:post\.comment|support):([a-f\d]{24})$/i)?.[1],
        announcementId: item._id,
      }),
    }));
    const totalCount = result.metadata[0]?.totalCount ?? 0;
    const pages = Math.ceil(totalCount / limit);
    return res.json({
      success: true,
      payload,
      metadata: {
        page,
        limit,
        totalCount,
        pages,
        prevPage: page > 1 ? page - 1 : 0,
        nextPage: page < pages ? page + 1 : 0,
      },
    });
  });

  public checkDelivery = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const { userTo, notificationType } = req.body;
    if (moderationAlerts.includes(notificationType)) {
      return res.status(403).json({ message: 'Moderation notices are created by the review workflow.' });
    }
    if (allSigningAlerts.includes(notificationType)) {
      return res.status(403).json({ message: 'Signing alerts are created by the review workflow.' });
    }
    if (userTo && !(await allowsNotification(String(userTo), notificationType, 'bell'))) {
      return res.status(201).json({ success: true });
    }
    next();
  });

  public openedOnly = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (moderationAlerts.includes(req.body?.notificationType)) {
      return res.status(403).json({ message: 'Moderation notices are created by the review workflow.' });
    }
    if (allSigningAlerts.includes(req.body?.notificationType)) {
      return res.status(403).json({ message: 'Signing alerts are created by the review workflow.' });
    }
    if (req.imposter) req.body = { opened: true };
    next();
  });

  constructor() {
    super(NCRUDHandler);
  }

  public sendAlert = asyncHandler(async (req: Request & AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      await this.handler.alertUsers(req.body);
      return res.status(200).json({ success: true, message: 'Notifications sent successfully.' });
    } catch (err) {
      console.error('Error sending notifications:', err);
      return res.status(500).json({ success: false, message: 'Error sending notifications.', error: err instanceof Error ? err.message : String(err) });
    }
  });

  public updateAll = asyncHandler(async (req: Request & AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      if (req.imposter) {
        await Notification.updateMany({ ...this.resourceScope(req), opened: false }, { $set: { opened: true } });
        return res.json({ success: true });
      }
      const results = await this.handler.updateAll(req.user._id, this.resourceScope(req));
      return res.status(200).json({ success: true, data: results.data, message: 'All resources updated successfully.' });
    } catch (err) {
      console.error('Error updating all resources:', err);
      return res.status(500).json({ success: false, message: 'Error updating all resources.', error: err instanceof Error ? err.message : String(err) });
    }
  });
}
