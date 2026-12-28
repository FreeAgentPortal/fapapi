import { NextFunction, Request, Response } from 'express';
import error from '../../../../middleware/error';
import { AuthenticatedRequest } from '../../../../types/AuthenticatedRequest';
import asyncHandler from '../../../../middleware/asyncHandler';
import { ProfileActionsHandler } from '../handlers/ProfileActionsHandler';
import { hasCitizenshipFields, hasConnections } from '../handlers/AtheleteProfileHandler';

export default class ProfileService {
  constructor(private readonly handler: ProfileActionsHandler = new ProfileActionsHandler()) {}

  public checkPrivateFieldsOwner = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (hasConnections(req.body ?? {}) && String(req.user.profileRefs?.athlete) !== req.params.id) {
      return res.status(403).json({ success: false, message: 'Only the athlete can update their connections.' });
    }
    if (hasCitizenshipFields(req.body ?? {}) && String(req.user.profileRefs?.athlete) !== req.params.id) {
      return res.status(403).json({ success: false, message: 'Only the athlete can update citizenship and passport details.' });
    }
    next();
  });

  public profile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const results = await this.handler.getProfile({ id: req.params.id, ownerProfileId: String(req.user.profileRefs?.athlete) });
      return res.status(201).json({ success: true, payload: results });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });

  public setTestAccount = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const payload = await this.handler.setTestAccount(req.params.id, req.body?.isTestAccount);
      return res.status(200).json({ success: true, payload });
    } catch (err) {
      return error(err, req, res);
    }
  });

  public previewEspn = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
    try {
      const payload = await this.handler.previewEspn(req.params.espnId);
      return res.status(200).json({ success: true, payload });
    } catch (err) {
      return error(err, req, res);
    }
  });

  public populateFromEspn = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const results = await this.handler.populateFromEspn(req.params.playerid, req.body?.espnId);
      return res.status(200).json({ success: true, payload: results });
    } catch (err) {
      return error(err, req, res);
    }
  });
}
