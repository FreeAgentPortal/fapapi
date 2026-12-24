import { NextFunction, Response } from 'express';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import asyncHandler from '../../../middleware/asyncHandler';
import { searchOwner } from './SearchPreference.service';
import { CRUDService } from '../../../utils/baseCRUD'; 
import { ReportHandler } from '../handlers/Report.handler';

export class ReportService extends CRUDService {
  protected resourceScope = searchOwner;
  protected scopedFilters = ['opened'];

  public openedOnly = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (req.imposter) {
      if (typeof req.body?.opened !== 'boolean') return res.status(403).json({ message: 'Only the viewed flag can change.' });
      req.body = { opened: req.body.opened };
    }
    next();
  });

  constructor() {
    super(ReportHandler);
    // if the routes require authentication, set this.requiresAuth
    // to true for the respective methods
    this.requiresAuth = {
      getResource: true,
      getResources: true,
      create: true,
      updateResource: true,
      removeResource: true,
    };
    this.queryKeys = ['reportId']
  }
}
