// modules/notification/NotificationService.ts
import { EmailService } from '../email/EmailService';
import { SMSService } from '../sms/SMSService';
import NAthleteEventsService from './NAthleteEvents.service';
import NAuthService from './NAuthService';
import NBillingEventsService from './NBillingEvents.service';
import NClaimService from './NClaimService';
import NConversationService from './NConversationService';
import NScoutService from './NScoutService';
import NSupportService from './NSupportService';
import NTeamsEventService from './NTeamsEvent.service';
import NUserService from './NUserService';
import SearchReportEventService from './SearchReportEvent.service';
import NProfileViewEventsService from './NProfileViewEvents.service';
import NInterestService from './NInterestService';
import { eventBus } from '../../../lib/eventBus';
import { onPostActivity } from '../handler/PostActivity.handler';
import { onSigningReviewed, onSigningSubmitted } from '../handler/SigningEvents.handler';

export default class NotificationService {
  constructor(
    private readonly nauthService: NAuthService = new NAuthService(),
    private readonly nclaimService: NClaimService = new NClaimService(),
    private readonly nticketService: NSupportService = new NSupportService(),
    private readonly searchReportEventService: SearchReportEventService = new SearchReportEventService(),
    private readonly nuserService: NUserService = new NUserService(),
    private readonly nconversationService: NConversationService = new NConversationService(),
    private readonly nscoutService: NScoutService = new NScoutService(),
    private readonly nteamsEventService: NTeamsEventService = new NTeamsEventService(),
    private readonly nathleteEventService: NAthleteEventsService = new NAthleteEventsService(),
    private readonly nbillingEventService: NBillingEventsService = new NBillingEventsService(),
    private readonly nprofileViewEventsService: NProfileViewEventsService = new NProfileViewEventsService(),
    private readonly ninterestService: NInterestService = new NInterestService()
  ) {}
  public init() {
    EmailService.init('sendgrid');
    SMSService.init('twilio');
    this.nauthService.init();
    this.nclaimService.init();
    this.nticketService.init();
    this.searchReportEventService.init();
    this.nuserService.init();
    this.nconversationService.init();
    this.nscoutService.init();
    this.nteamsEventService.init();
    this.nathleteEventService.init();
    this.nbillingEventService.init();
    this.nprofileViewEventsService.init();
    this.ninterestService.init();
    eventBus.subscribe('feed.post.interaction', onPostActivity);
    eventBus.subscribe('signing.submitted', onSigningSubmitted);
    eventBus.subscribe('signing.reviewed', onSigningReviewed);
  }
}
