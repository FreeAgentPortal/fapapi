import { Request, Response } from 'express';
import error from '../../../../middleware/error';
import { AuthenticatedRequest } from '../../../../types/AuthenticatedRequest';
import asyncHandler from '../../../../middleware/asyncHandler';
import { ProfileActionsHandler } from '../handlers/ProfileActionsHandler';

export default class ProfileService {
  constructor(private readonly handler: ProfileActionsHandler = new ProfileActionsHandler()) {}

  public profile = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<Response> => {
    try {
      const results = await this.handler.getProfile({ id: req.params.id });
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
