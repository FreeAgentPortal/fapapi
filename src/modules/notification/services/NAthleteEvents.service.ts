// modules/notification/NotificationService.ts
import { eventBus } from '../../../lib/eventBus';
import AthleteEventHandler from '../handler/AthleteEvents.handler';
import ProfileEventHandler from '../handler/ProfileEvent.handler';

/**
 * @Description - Handles the notification services related to athlete events.
 */
export default class NAthleteEvents {
  constructor(
    private readonly handler: AthleteEventHandler = new AthleteEventHandler(),
    private readonly profileHandler: ProfileEventHandler = new ProfileEventHandler()
  ) {}
  public init() {
    eventBus.subscribe('athlete.profilePopulated', this.profileHandler.profilePopulated);
    eventBus.subscribe('athlete.espnImportFailed', this.profileHandler.espnImportFailed);
    eventBus.subscribe('athlete.profile.completion.alert', this.handler.profileIncomplete);
    eventBus.subscribe('athlete.representation.invited', this.handler.representationInvitationReceived);
    eventBus.subscribe(
      'agent.managed-athlete.notification.requested',
      this.handler.managedAthleteUpdated 
    );
  }
}
