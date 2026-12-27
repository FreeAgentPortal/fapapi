import { Model, Types } from 'mongoose';
import { EmailService } from '../email/EmailService';
import { deliverContacts, deliverNotification } from '../services/NotificationDelivery.service';
import { ModelKey, ModelMap } from '../../../utils/ModelMap';
import { SMSService } from '../sms/SMSService';
import User from '../../auth/model/User';

interface AthleteRepresentationInviteEvent {
  assignmentId: string;
  athleteProfileId: string;
  athleteUserId?: string;
  agentProfileId: string;
  invitedByUserId: string;
  message?: string;
}

interface ManagedAthleteNotificationRequestedEvent {
  outboxId: string;
  notificationType: 'agent.athlete-profile.updated' | 'agent.athlete-resume.updated';
  userTo: string;
  userFrom: string;
  entityId: string;
  message: string;
  description: string;
}

export default class AthleteEventHandler {
  private modelMap: Record<ModelKey, Model<any>> = ModelMap;

  /**
   * Send profile incomplete email notification
   */
  private async sendProfileIncompleteEmail(event: any): Promise<void> {
    try {
      await EmailService.sendEmail({
        to: event.email,
        subject: 'Profile Incomplete',
        templateId: 'd-f807153c7f5142e3963652e9b71feee9',
        data: {
          ...event,
          subject: 'Profile Incomplete',
          profileUrl: `https://athlete.thefreeagentportal.com/account_details/profile`,
          currentYear: new Date().getFullYear(),
        },
      });
      console.info(`[Notification]: Profile incomplete email sent to ${event.email}`);
    } catch (error) {
      console.error(`[Notification]: Error sending profile incomplete email to ${event.email}:`, error);
    }
  }

  /**
   * Send profile incomplete SMS notification
   */
  private async sendProfileIncompleteSMS(event: any): Promise<void> {
    try {
      // Check if phone number is provided
      if (!event.phoneNumber) {
        console.warn(`[Notification]: No phone number provided for user ${event.userId}, skipping SMS notification`);
        return;
      }

      await SMSService.sendSMS({
        to: event.phoneNumber,
        data: {
          contentSid: 'HX762f1dc9c222adbc92383b2f53bdd222',
          contentVariables: {
            message: `Hello ${event.fullName}, our records indicate that your profile is incomplete. 
            Please update your profile to get the most out of our platform.
            Athlete's with a complete profile get 3x more views!
            Visit: https://athlete.thefreeagentportal.com/account_details/profile`,
          },
        },
      });
      console.info(`[Notification]: Profile incomplete SMS sent to ${event.phoneNumber}`);
    } catch (error) {
      console.error(`[Notification]: Error sending SMS to ${event.phoneNumber}:`, error);
    }
  }

  profileIncomplete = async (event: any) => {
    console.info(`[Notification]: Sending profile incomplete alert to ${event.email}`);

    const user = await User.findOne({ _id: event.userId?._id ?? event.userId, isActive: { $ne: false } })
      .select('notificationSettings email phoneNumber').lean();
    if (!user) return;
    const current = { ...event, userId: user._id, email: user.email || event.email, phoneNumber: user.phoneNumber };
    await Promise.all(deliverContacts(user, 'profile', {
      email: () => this.sendProfileIncompleteEmail(current),
      sms: () => this.sendProfileIncompleteSMS(current),
    }));

    console.info(`[Notification]: Profile incomplete alert processing completed for ${event.email}`);
  };

  private async sendRepresentationInviteEmailPlaceholder(user: any, event: AthleteRepresentationInviteEvent, agentDisplayName: string): Promise<void> {
    if (!user?.email) {
      console.warn(
        `[Notification]: No email found for athlete user ${user?._id || event.athleteUserId || event.athleteProfileId}, skipping representation invite email placeholder`
      );
      return;
    }

    if (user.notificationSettings?.accountNotificationEmail === false) {
      console.info(`[Notification]: User ${user._id} has email alerts disabled, skipping representation invite email placeholder`);
      return;
    }

    // TODO: Implement athlete representation invite email delivery when the email template and copy are available.
    console.info(`[Notification]: Representation invite email placeholder for ${user.email} from ${agentDisplayName} on assignment ${event.assignmentId}`);
  }

  representationInvitationReceived = async (event: AthleteRepresentationInviteEvent) => {
    console.info(`[Notification]: Recording representation invite notification for athlete ${event.athleteProfileId}`);

    try {
      const [rawAthleteProfile, initialAthleteUser, rawAgentProfile] = await Promise.all([
        this.modelMap['athlete'].findById(event.athleteProfileId).lean(),
        User.findById(event.athleteUserId).lean(),
        this.modelMap['agent'].findById(event.agentProfileId).lean(),
      ]);
      const athleteProfile = rawAthleteProfile as any;
      const agentProfile = rawAgentProfile as any;

      const recipientUserId = event.athleteUserId || athleteProfile?.userId?.toString();
      if (!recipientUserId) {
        console.warn(`[Notification]: Unable to resolve athlete user for representation invite ${event.assignmentId}, skipping in-app notification`);
        return;
      }

      const agentDisplayName = agentProfile?.displayName || agentProfile?.agencyName || 'An agent';
      const athleteUser = initialAthleteUser || (await User.findById(recipientUserId).lean());
      const message = event.message?.trim()
        ? `${agentDisplayName} invited you to representation on Free Agent. Message: ${event.message.trim()}`
        : `${agentDisplayName} invited you to representation on Free Agent.`;

      await Promise.all([
        deliverNotification({
          userId: recipientUserId, senderId: event.invitedByUserId, athleteId: event.athleteProfileId,
          type: 'agent.representation.invited', entityId: event.assignmentId,
          description: 'New representation invitation', message,
        }),
        this.sendRepresentationInviteEmailPlaceholder(athleteUser, event, agentDisplayName),
      ]);

      console.info(`[Notification]: Representation invite notification created for athlete user ${recipientUserId}`);
    } catch (error) {
      console.error(`[Notification]: Error recording representation invite notification for athlete ${event.athleteProfileId}:`, error);
    }
  };

  managedAthleteUpdated = async (event: ManagedAthleteNotificationRequestedEvent) => {
    await deliverNotification({
      userId: event.userTo, senderId: event.userFrom, type: event.notificationType,
      athleteId: event.notificationType === 'agent.athlete-profile.updated' ? event.entityId : undefined,
      entityId: event.entityId, dedupeKey: event.outboxId, description: event.description, message: event.message,
    });
  };

  athleteViewRecorded = async (event: any) => {
    console.info(`[Notification]: Recording athlete view notification for athlete ${event.athleteId}`);
    try {
      // we need to locate the profile, then locate the billing information
      const athleteProfile = await this.modelMap['athlete'].findById(event.athleteId).select('userId');
      if (!athleteProfile?.userId) {
        console.warn(`[Notification]: Athlete profile not found for ${event.athleteId}, skipping athlete view notification`);
        return;
      }
      // next find the billing information
      const billingInfo = await this.modelMap['billing'].findOne({ profileId: athleteProfile._id });
      if (!billingInfo) {
        console.warn(`[Notification]: Billing information not found for athlete ${event.athleteId}, skipping athlete view notification`);
        return;
      }

      // determine if the athletes plan includes seeing who viewed their profile, or if its only
      // general information
      const plan = await this.modelMap['plan'].findById(billingInfo.planId);
      if (!plan) {
        console.warn(`[Notification]: Plan information not found for athlete ${event.athleteId}, skipping athlete view notification`);
        return;
      }
      const canSeeViewers = plan.features.includes('view_profile_viewers');
      const viewer = canSeeViewers ? await this.modelMap['team'].findById(event.viewerId).lean() : null;
      const message = canSeeViewers
        ? `${(viewer as any)?.name || 'A team'} viewed your profile.`
        : 'Someone viewed your profile.';
      await deliverNotification({
        userId: athleteProfile.userId, athleteId: event.athleteId, type: 'athlete.view.recorded',
        entityId: event.viewerId, eventId: event.viewId ?? new Types.ObjectId(), message,
      });
    } catch (error) {
      console.error(`[Notification]: Error recording athlete view notification for athlete ${event.athleteId}:`, error);
    }
  };
}
