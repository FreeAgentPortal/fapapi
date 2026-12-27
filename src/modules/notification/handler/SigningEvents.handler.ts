import logger from '../../../utils/logger';
import User from '../../auth/model/User';
import { SigningModel } from '../../feed/model/Signing.model';
import AdminModel from '../../profiles/admin/model/AdminModel';
import Notification from '../model/Notification';

function findReport(signingId: string, status: 'pending' | 'approved' | 'rejected', reviewedAt?: Date) {
  return SigningModel.findOne({
    _id: signingId, status, ...(reviewedAt && { reviewedAt }), submittedByRole: { $in: ['athlete', 'team'] },
  }).select('athlete team submittedBy submittedByRole')
    .populate<{ athlete: { fullName: string } | null }>('athlete', 'fullName')
    .populate<{ team: { name: string } | null }>('team', 'name')
    .lean();
}

export async function onSigningReviewed({ signingId, status, reviewedAt }: {
  signingId: string;
  status: 'approved' | 'rejected';
  reviewedAt: Date;
}) {
  const signing = await findReport(signingId, status, reviewedAt);
  if (!signing?.submittedBy) return;

  const counterpart = signing.submittedByRole === 'team' ? signing.athlete?.fullName : signing.team?.name;
  const type = `signing.${signing.submittedByRole}.${status}`;
  await Notification.insertNotification(
    String(signing.submittedBy), null, `Signing ${status}`,
    `Your signing report${counterpart ? ' with ' + counterpart : ''} was ${status}.`,
    type, signingId, `${type}:${signingId}:${reviewedAt.toISOString()}`
  );
}

export async function onSigningSubmitted({ signingId }: { signingId: string }) {
  const signing = await findReport(signingId, 'pending');
  if (!signing) return;

  const reviewers = await AdminModel.distinct('user', { $or: [{ roles: 'admin' }, { permissions: 'admin' }] });
  const recipients = await User.distinct('_id', {
    _id: { $in: reviewers }, isActive: { $ne: false }, pendingRemoval: { $ne: true },
  });
  const message = signing.athlete && signing.team
    ? `Review the signing of ${signing.athlete.fullName} with ${signing.team.name}.`
    : 'A new signing is awaiting approval.';
  await Promise.all(recipients.map(async userId => {
    try {
      await Notification.insertNotification(
        String(userId), null, 'Signing submitted', message, 'signing.submitted', signingId,
        `signing.submitted:${signingId}:${userId}`
      );
    } catch (err) {
      logger.error({ err, signingId, userId }, 'Could not deliver signing notification.');
    }
  }));
}
