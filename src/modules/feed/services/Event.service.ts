import { NextFunction, Request, Response } from 'express';
import { isObjectIdOrHexString, Types } from 'mongoose';
import TeamModel from '../../profiles/team/model/TeamModel';
import asyncHandler from '../../../middleware/asyncHandler';
import { CRUDService } from '../../../utils/baseCRUD';
import { EventHandler } from '../handlers/Event.handler';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import error from '../../../middleware/error';
import { ActivityClient } from '../util/ActivityClient';
import { EventDocument } from '../model/Event.model';
import { mapEventCreated } from '../util/activityMapper';
import logger from '../../../utils/logger';

export class EventService extends CRUDService {
  protected resourceScope(req: AuthenticatedRequest) {
    return req.imposter ? { teamProfileId: new Types.ObjectId(req.imposter.teamId) } : undefined;
  }
  protected scopedFilters = ['startsAt', 'status', 'isActive'];

  public bindOrganizer = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    if (req.imposter) {
      req.body = { ...req.body, teamProfileId: req.imposter.teamId };
      if (req.method === 'POST') req.body.createdByUserId = req.imposter.actorId;
      else delete req.body.createdByUserId;
    }
    next();
  });

  constructor() {
    super(EventHandler);
  }

  public checkEventCreation = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const organizer = req.body?.teamProfileId;
    if (!isObjectIdOrHexString(organizer)) {
      return res.status(400).json({ message: 'A valid team profile is required.' });
    }
    // Check both sides so changing the organizer cannot bypass the caller's restriction.
    const teamIds = [organizer, req.user.profileRefs?.team].filter(Boolean);
    if (await TeamModel.exists({ _id: { $in: teamIds }, isTestAccount: true })) {
      return res.status(403).json({ message: 'Event creation is disabled for test teams.' });
    }
    next();
  });

  public getEventsStatsByTeam = asyncHandler(async (req: AuthenticatedRequest | Request, res: Response) => {
    try {
      const teamId = req.params.teamId;
      const support = (req as AuthenticatedRequest).imposter;
      if (support && teamId !== support.teamId) return res.status(403).json({ message: 'Outside the selected team.' });
      const stats = await this.handler.getEventStatistics(teamId);
      res.json(stats);
    } catch (err) {
      logger.error({ err, teamId: req.params.teamId }, '[EventService] Failed to get event stats by team.');
      error(err, req, res);
    }
  });

  protected async afterCreate(doc: EventDocument): Promise<void> {
    try {
      // only publish activity for active events
      if (doc.status === 'active') {
        await ActivityClient.publish(
          mapEventCreated({
            eventId: doc._id.toString(),
            teamId: doc.teamProfileId as unknown as string,
            sport: doc.sport,
            title: doc.title,
            kind: doc.type,
            startsAt: doc.startsAt,
            // for thumbUrl, we could use the media array, filter out all results that are
            // not images, and pick the first one as a thumbnail
            thumbUrl: doc.media?.find((m) => m.kind === 'image')?.url,
          })
        );
      }
    } catch (error) {
      logger.error({ err: error, eventId: doc._id }, '[EventService] Error publishing activity.');
    }
  }
}
