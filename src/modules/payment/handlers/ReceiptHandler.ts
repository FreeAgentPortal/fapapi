import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { CRUDHandler } from '../../../utils/baseCRUD';
import Receipt, { ReceiptType } from '../models/Receipt';

export class ReceiptHandler extends CRUDHandler<ReceiptType> {
  constructor() {
    super(Receipt);
  }

  // Standalone user details keep their login-wide statistics. Athlete details use one billing account.
  async paymentStatistics(id: string, byBillingAccount = false): Promise<any> {
    try {
      const receipts = await this.Schema.find(byBillingAccount ? { billingAccountId: id } : { userId: id }).select('type status amount createdAt').lean();
      const totalReceipts = receipts.length;
      const successful = (status: string) => ['success', 'succeeded', 'completed'].includes(status);
      const payments = receipts.filter(r => r.type !== 'refund' && r.type !== 'void' && successful(r.status));
      const totalAmountPaid = payments.reduce((sum, r) => sum + r.amount, 0);
      const totalRefunds = receipts.filter(r => r.status === 'refunded' || (r.type === 'refund' && successful(r.status))).length;
      const totalFailedPayments = receipts.filter(r => r.status === 'failed').length;
      const lastSuccessfulPayment = payments.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];

      return {
        totalReceipts,
        totalAmountPaid,
        totalRefunds,
        totalFailedPayments,
        lastSuccessfulPaymentDate: lastSuccessfulPayment ? lastSuccessfulPayment.createdAt : null,
      };
    } catch (error: any) {
      throw new ErrorUtil(`Failed to generate payment statistics: ${error.message}`, 400);
    }
  }
}
