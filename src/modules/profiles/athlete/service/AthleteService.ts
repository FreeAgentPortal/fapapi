import { Request, Response } from 'express';
import { eventBus } from '../../../../lib/eventBus';
import error from '../../../../middleware/error';
import { AdvFilters } from '../../../../utils/advFilter/AdvFilters';
import { AuthenticatedRequest } from '../../../../types/AuthenticatedRequest';
import asyncHandler from '../../../../middleware/asyncHandler';
import { AthleteProfileHandler, AthleteProfileInput, PublicAthleteDirectoryHandler } from '../handlers/AtheleteProfileHandler';
import { IAthlete } from '../models/AthleteModel';
import { CRUDService } from '../../../../utils/baseCRUD';
import { ProfileActionsHandler } from '../handlers/ProfileActionsHandler';
import logger from '../../../../utils/logger';

export default class AthleteService extends CRUDService {
  constructor({ includeTestAccounts = false } = {}) {
    super(includeTestAccounts ? AthleteProfileHandler : PublicAthleteDirectoryHandler);
    this.queryKeys = ['fullName', 'college', 'email'];
  }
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
