import { Request, Response } from 'express';
import { eventBus } from '../../../../lib/eventBus';
import error from '../../../../middleware/error';
import asyncHandler from '../../../../middleware/asyncHandler';
import { AthleteProfileInput, PublicAthleteDirectoryHandler } from '../handlers/AtheleteProfileHandler';
import { AdminAthleteDirectory } from '../handlers/AdminAthleteDirectory';
import { IAthlete } from '../models/AthleteModel';
import { CRUDService } from '../../../../utils/baseCRUD';
import { ProfileActionsHandler } from '../handlers/ProfileActionsHandler';
import logger from '../../../../utils/logger';

export default class AthleteService extends CRUDService {
  constructor() {
    super(PublicAthleteDirectoryHandler);
    this.queryKeys = ['fullName', 'college', 'email'];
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
