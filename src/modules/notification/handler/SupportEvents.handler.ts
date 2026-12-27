import { deliverNotification } from '../services/NotificationDelivery.service';
import User from '../../auth/model/User';
import { EmailService } from '../email/EmailService';
import Notification from '../model/Notification';

export default class SupportEventHandler {
  onTicketUpdated = async (event: any) => {
    console.info(`[Notification] Ticket: ${event.ticket._id} updated`);
    const requester = event.ticket.requester?._id ?? event.ticket.requester;
    const senderId = event.user?._id ?? event.message?.user;
    if (requester && senderId && !event.isUser && String(requester) !== String(senderId)) {
      await deliverNotification({
        userId: requester, senderId, type: 'support', entityId: event.ticket._id, eventId: event.message?._id,
        dedupeKey: event.message?._id ? `support:${event.message._id}` : undefined,
        description: `New message on ticket #${event.ticket.subject}`,
        message: `${event.user?.fullName || 'Support'} has sent a new message on ticket #${event.ticket.subject}`,
      });
    }

    // add a notification to the tickets assigned agent if there is one
    if (event.assignee) {
      // find the agent
      const agent = await User.findById(event.assignee);
      // if the agent is found, add the notification
      if (agent) {
        await Notification.insertNotification(
          agent._id as any,
          event.user ? event.user._id : null,
          `New message on ticket #${event.ticket.subject}`,
          `${event.user ? event.user.fullName : event.body?.fullName} has sent a new message on ticket #${event.ticket.subject}`,
          'support',
          event.ticket._id
        );
      }
    }
  };
  onTicketCreated = async (event: any) => {
    console.info(`[Notification] Ticket: ${event.ticket._id} created`);
  };
}
