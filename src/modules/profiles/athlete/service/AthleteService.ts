import { NextFunction, Request, Response } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import { AuthenticatedRequest } from '../../../../types/AuthenticatedRequest';
import TeamModel from '../../team/model/TeamModel';
import { eventBus } from '../../../../lib/eventBus';
import error from '../../../../middleware/error';
import asyncHandler from '../../../../middleware/asyncHandler';
import { AthleteProfileInput, PublicAthleteDirectoryHandler, TeamAthleteDirectoryHandler } from '../handlers/AtheleteProfileHandler';
import { AdminAthleteDirectory } from '../handlers/AdminAthleteDirectory';
import { IAthlete } from '../models/AthleteModel';
import { CRUDService } from '../../../../utils/baseCRUD';
import { ProfileActionsHandler } from '../handlers/ProfileActionsHandler';
import logger from '../../../../utils/logger';

const directoryQueryKeys = ['fullName', 'college', 'email'];

export class TeamAthleteDirectoryService extends CRUDService {
  constructor() {
    super(TeamAthleteDirectoryHandler);
    this.queryKeys = directoryQueryKeys;
  }

  requireActiveTeam = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const teamId = req.user.profileRefs?.team;
    const member = isObjectIdOrHexString(teamId) && req.user.isActive !== false && await TeamModel.exists({
      _id: teamId,
      isActive: { $ne: false },
      ...(req.user.supportTeamId === String(teamId) ? {} : { 'linkedUsers.user': req.user._id }),
    });
    if (!member) return res.status(403).json({ success: false, message: 'Active team membership required.' });
    res.set('Cache-Control', 'private, no-store');
    next();
  });
}

export default class AthleteService extends CRUDService {
  constructor() {
    super(PublicAthleteDirectoryHandler);
    this.queryKeys = directoryQueryKeys;
  }

  public getAdminDirectory = asyncHandler(async (req: Request, res: Response) => {
    try {
      const result = await new AdminAthleteDirectory().search(req.query);
      return res.status(200).json({ success: true, ...result });
    } catch (err) {
      return error(err, req, res);
    }
  });

  async createProfile(userId: string, data: AthleteProfileInput): Promise<IAthlete> {
    return await this.handler.create({ ...data, userId });
  }

  async importRegistrationEspn(profileId: string, userId: IAthlete['userId'], input: unknown): Promise<void> {
    try {
      const espnId = typeof input === 'number' && Number.isSafeInteger(input) ? String(input) : input;
      await new ProfileActionsHandler().populateFromEspn(profileId, espnId, userId);
    } catch (err) {
      logger.warn({ err, profileId }, 'Registration ESPN import failed');
      await eventBus.publish('athlete.espnImportFailed', { profileId, userId });
    }
  }
}
