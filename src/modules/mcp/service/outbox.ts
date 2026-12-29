import { Delivery, Action } from '../model/McpGrant';
import { eventBus } from '../../../lib/eventBus';
import { ActivityClient } from '../../feed/util/ActivityClient';
import { PostModel } from '../../feed/model/Post.model';
import { mapPostCreated } from '../../feed/util/mapPostCreated';
import { MessageModel } from '../../messaging/models/Message';
import { AthleteTeamInterestModel } from '../../interests/models/AthleteTeamInterest';

// Publish only notifications for committed mutations. A worker lease allows recovery after restart.
export async function flushDeliveries() {
  await Action.updateMany(
    { status: { $in: ['pending', 'confirmation_required'] }, expiresAt: { $lte: new Date() } },
    { $set: { status: 'expired' }, $unset: { input: 1, before: 1 } }
  );
  for (let n = 0; n < 20; n++) {
    const row = await Delivery.findOneAndUpdate(
      { due: { $lte: new Date() }, attempts: { $lt: 10 } },
      { $set: { due: new Date(Date.now() + 120000) }, $inc: { attempts: 1 } },
      { new: true }
    );
    if (!row) return;
    if (row.event === 'post') {
      const post = await PostModel.findById(row.reference);
      const input = post && !post.isDeleted && mapPostCreated(post);
      if (input) await ActivityClient.publish(input);
    } else if (row.event === 'conversation.message') {
      const message = await MessageModel.findById(row.reference);
      if (message) await eventBus.publish(row.event, { message });
    } else {
      const interest = await AthleteTeamInterestModel.findById(row.reference);
      if (interest)
        await eventBus.publish(row.event, {
          interestId: String(interest._id),
          athleteProfileId: String(interest.athleteProfile),
          teamProfileId: String(interest.teamProfile),
          initiatedByUserId: String(interest.initiatedByUser),
        });
    }
    await Delivery.deleteOne({ _id: row._id });
  }
}
