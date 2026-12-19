import { CRUDService } from '../../../utils/baseCRUD';
import BillingCRUDHandler from '../handlers/BillingCRUD.handler';
import { Request, Response } from 'express';
import type { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import error from '../../../middleware/error';
import { BillingCreditLedger } from './BillingCreditLedger';

export default class BillingService extends CRUDService {
  constructor() {
    super(BillingCRUDHandler);
    this.requiresAuth = {
      getResources: true,
      getResource: true,
      create: true,
      updateResource: true,
      removeResource: true,
    };
  }

  public creditHistory = async (req: Request, res: Response) => {
    try {
      const payload = await BillingCreditLedger.history(req.params.id, Number(req.query.page ?? 1));
      return res.json({ success: true, payload });
    } catch (err) {
      return error(err, req, res);
    }
  };

  public adjustCredits = async (req: Request, res: Response) => {
    try {
      const payload = await BillingCreditLedger.adjust(req.params.id, (req as AuthenticatedRequest).user, req.body);
      return res.status(201).json({ success: true, payload });
    } catch (err) {
      return error(err, req, res);
    }
  };
}
