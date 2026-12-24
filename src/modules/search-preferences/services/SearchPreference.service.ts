import { Types } from 'mongoose';
import { NextFunction, Response } from 'express';
import asyncHandler from '../../../middleware/asyncHandler';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { CRUDService } from '../../../utils/baseCRUD';
import { SearchPreferencesHandler } from '../handlers/Search.handler';
import error from '../../../middleware/error';

export function searchOwner(req: AuthenticatedRequest) {
  return req.imposter ? { ownerType: 'team', ownerId: new Types.ObjectId(req.imposter.teamId) } : undefined;
}

export class SearchPreferencesService extends CRUDService {
  protected resourceScope = searchOwner;
  protected scopedFilters = ['frequencyType', 'isActive', 'status'];

  public pinOwner = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    const owner = searchOwner(req);
    if (owner) req.body = { ...req.body, ...owner };
    next();
  });

  constructor() {
    super(SearchPreferencesHandler);
    // if the routes require authentication, set this.requiresAuth
    // to true for the respective methods
    this.requiresAuth = {
      getResource: true,
      getResources: true,
      create: true,
      updateResource: true,
      removeResource: true,
    };
    this.queryKeys = ['name', 'description', 'tags'];
  }

  public create = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const data = { ...req.body, user: req.user?._id, ownerId: req.user.profileRefs[req.body.ownerType], ...searchOwner(req) };
      await this.beforeCreate(data);
      const result = await this.handler.create(data);
      await this.afterCreate(result);
      return res.status(201).json({ success: true, payload: { _id: result._id } });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });
}
