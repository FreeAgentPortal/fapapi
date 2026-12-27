import { NextFunction, Request, Response } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import { eventBus } from '../../../lib/eventBus';
import logger from '../../../utils/logger';
import asyncHandler from '../../../middleware/asyncHandler';
import error from '../../../middleware/error';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { CRUDService } from '../../../utils/baseCRUD';
import AdminModel from '../../profiles/admin/model/AdminModel';
import { AthleteModel } from '../../profiles/athlete/models/AthleteModel';
import TeamModel from '../../profiles/team/model/TeamModel';
import { SigningHandler } from '../handlers/Signing.handler';
import { SigningModel, signingStatuses, SigningStatus } from '../model/Signing.model';

function signingDay(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new ErrorUtil('Enter a valid signing date.', 400);
  }
  const day = value.slice(0, 10);
  const date = new Date(day);
  if (date.toISOString().slice(0, 10) !== day) throw new ErrorUtil('Enter a valid signing date.', 400);
  // A date-only input may already be tomorrow in the easternmost time zone.
  if (date.getTime() > Date.now() + 14 * 3600000) throw new ErrorUtil('The signing date cannot be in the future.', 400);
  return date;
}

function duplicateSigning() {
  return new ErrorUtil('A signing for this athlete, team and date has already been reported.', 409);
}

export default class SigningService extends CRUDService {
  declare protected handler: SigningHandler;

  constructor() {
    super(SigningHandler);
    this.requiresAuth = { getResource: true, removeResource: true };
  }

  public requireAdmin = asyncHandler(async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const admin =
        !req.imposter &&
        (await AdminModel.exists({
          user: req.user._id,
          $or: [{ roles: 'admin' }, { permissions: 'admin' }],
        }));
      if (!admin) return res.status(403).json({ message: 'An administrator account is required.' });
      res.locals.signingAdmin = admin._id;
      next();
    } catch (err) {
      return error(err, req, res);
    }
  });

  public publicList = asyncHandler((req: Request, res: Response) => this.list(req, res, false));
  public adminList = asyncHandler((req: Request, res: Response) => this.list(req, res, true));

  public pendingCount = asyncHandler(async (req: Request, res: Response) => {
    try {
      const pending = await SigningModel.countDocuments({ status: 'pending' });
      return res.set('Cache-Control', 'private, no-store').json({ success: true, payload: { pending } });
    } catch (err) {
      return error(err, req, res);
    }
  });

  private async list(req: Request, res: Response, admin: boolean) {
    try {
      const page = Number(req.query.pageNumber || 1);
      const limit = Number(req.query.pageLimit || req.query.limit || 10);
      const status = admin ? (req.query.status as SigningStatus | undefined) : undefined;
      const signingId = admin ? req.query.signingId : undefined;
      if (signingId !== undefined && (typeof signingId !== 'string' || !isObjectIdOrHexString(signingId))) {
        throw new ErrorUtil('Invalid signing ID.', 400);
      }
      const keyword = admin && typeof req.query.keyword === 'string' ? req.query.keyword.trim().slice(0, 100) : '';
      if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw new ErrorUtil('Invalid pagination.', 400);
      }
      if (status !== undefined && !signingStatuses.includes(status)) throw new ErrorUtil('Invalid signing status.', 400);
      const result = await this.handler.list({ admin, signingId, status, keyword, page, limit });
      return res.json({ success: true, ...result });
    } catch (err) {
      return error(err, req, res);
    }
  }

  private async reporter(req: AuthenticatedRequest) {
    const role = req.get('X-Service-Name');
    if (req.imposter || (role !== 'athlete' && role !== 'team')) {
      throw new ErrorUtil('A linked athlete or team account is required.', 403);
    }
    const id = req.user.profileRefs?.[role];
    const profile = { _id: id, isActive: { $ne: false }, isTestAccount: { $ne: true } };
    const linked =
      id &&
      isObjectIdOrHexString(id) &&
      (role === 'team' ? await TeamModel.exists({ ...profile, 'linkedUsers.user': req.user._id }) : await AthleteModel.exists({ ...profile, userId: req.user._id }));
    if (!linked) throw new ErrorUtil('An active linked profile is required to report signings.', 403);
    return { role, id: String(id) } as const;
  }

  public mySignings = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { role, id } = await this.reporter(req);
      res.set('Cache-Control', 'private, no-store');
      if (req.query.summary === 'true') {
        const pending = await SigningModel.countDocuments({ submittedByRole: role, [role]: id, status: 'pending' });
        return res.json({ success: true, payload: { pending } });
      }
      const page = Number(req.query.pageNumber || 1);
      const status = req.query.status as SigningStatus | undefined;
      if (!Number.isSafeInteger(page) || page < 1) throw new ErrorUtil('Invalid page.', 400);
      if (status !== undefined && !signingStatuses.includes(status)) throw new ErrorUtil('Invalid signing status.', 400);
      const result = await this.handler.submissions(role, id, page, status);
      return res.json({ success: true, ...result });
    } catch (err) {
      return error(err, req, res);
    }
  });

  private async validateSigning(athlete: string, team: string, signedDate: Date, verifiedRole?: 'athlete' | 'team', id?: string) {
    if (!isObjectIdOrHexString(athlete) || !isObjectIdOrHexString(team)) {
      throw new ErrorUtil('A valid athlete and team are required.', 400);
    }
    const eligible = { isActive: { $ne: false }, isTestAccount: { $ne: true } };
    const [player, club] = await Promise.all([
      verifiedRole === 'athlete' || AthleteModel.exists({ _id: athlete, ...eligible }),
      verifiedRole === 'team' || TeamModel.exists({ _id: team, ...eligible }),
    ]);
    if (!player || !club) throw new ErrorUtil('These profiles are unavailable for this signing.', 403);

    // Legacy records may have a time component. The unique index covers concurrent date-only writes.
    if (
      await SigningModel.exists({
        athlete,
        team,
        ...(id && { _id: { $ne: id } }),
        signedDate: { $gte: signedDate, $lt: new Date(signedDate.getTime() + 86400000) },
      })
    )
      throw duplicateSigning();
  }

  public submit = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { role, id } = await this.reporter(req);
      const athlete = role === 'athlete' ? id : req.body?.athlete;
      const team = role === 'team' ? id : req.body?.team;
      const signedDate = signingDay(req.body?.signedDate);
      await this.validateSigning(athlete, team, signedDate, role);
      const signing = await this.handler.create({
        athlete,
        team,
        signedDate,
        status: 'pending',
        submittedByRole: role,
        submittedBy: req.user._id,
      });
      const signingId = String(signing._id);
      // The report is already saved. A delivery failure must not prompt a duplicate submission.
      await eventBus.publish('signing.submitted', { signingId }).catch((err) => {
        logger.error({ err, signingId }, 'Could not notify signing reviewers.');
      });
      return res.status(201).json({ success: true, payload: { status: 'pending' } });
    } catch (err: any) {
      return error(err?.code === 11000 ? duplicateSigning() : err, req, res);
    }
  });

  public saveSigning = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    try {
      const id = req.params.id;
      if (id && !isObjectIdOrHexString(id)) throw new ErrorUtil('Invalid signing ID.', 400);
      const existing = id ? await SigningModel.findById(id).lean() : null;
      if (id && !existing) throw new ErrorUtil('Signing not found.', 404);
      const body = req.body ?? {};
      const athlete = body.athlete ?? existing?.athlete;
      const team = body.team ?? existing?.team;
      const signedDate = signingDay(body.signedDate ?? existing?.signedDate.toISOString());
      const previous = existing?.status ?? 'approved';
      const status = body.status ?? previous;
      if (!signingStatuses.includes(status)) throw new ErrorUtil('Invalid signing status.', 400);
      // Allow notes and rejection even if a profile became inactive after submission.
      const changed = !existing || String(athlete) !== String(existing.athlete) || String(team) !== String(existing.team) || signedDate.getTime() !== existing.signedDate.getTime();
      if (changed || (status === 'approved' && previous !== 'approved')) {
        await this.validateSigning(athlete, team, signedDate, undefined, id);
      }

      const notes = body.notes ?? existing?.notes ?? '';
      const announcement = body.announcement ?? existing?.announcement ?? '';
      const socialPosted = body.socialPosted ?? existing?.socialPosted ?? false;
      if (typeof notes !== 'string' || typeof announcement !== 'string' || typeof socialPosted !== 'boolean') {
        throw new ErrorUtil('Invalid notes or social post.', 400);
      }
      if (socialPosted && status !== 'approved') throw new ErrorUtil('Only approved signings can be marked posted.', 400);
      const changes = {
        athlete,
        team,
        signedDate,
        status,
        notes,
        announcement,
        socialPosted,
        ...((!existing || previous !== status) &&
          status !== 'pending' && {
            admin: res.locals.signingAdmin,
            reviewedAt: new Date(),
          }),
      };
      if (existing) {
        if (body.updatedAt !== undefined && body.updatedAt !== existing.updatedAt?.toISOString()) {
          throw new ErrorUtil('This signing changed. Refresh and review the latest version.', 409);
        }
        const saved = await SigningModel.findOneAndUpdate(
          { _id: id, updatedAt: existing.updatedAt },
          { $set: changes, ...(status === 'pending' && { $unset: { admin: 1, reviewedAt: 1 } }) },
          { runValidators: true, new: true }
        );
        if (!saved) throw new ErrorUtil('This signing changed. Refresh and review the latest version.', 409);
        if (previous !== saved.status && saved.status !== 'pending' && saved.submittedBy && saved.submittedByRole !== 'admin') {
          await eventBus.publish('signing.reviewed', { signingId: id, status: saved.status, reviewedAt: saved.reviewedAt }).catch((err) => {
            logger.error({ err, signingId: id }, 'Could not notify the signing submitter.');
          });
        }
      } else {
        await this.handler.create({ ...changes, submittedByRole: 'admin', submittedBy: req.user._id });
      }
      return res.status(existing ? 200 : 201).json({ success: true });
    } catch (err: any) {
      return error(err?.code === 11000 ? duplicateSigning() : err, req, res);
    }
  });
}
