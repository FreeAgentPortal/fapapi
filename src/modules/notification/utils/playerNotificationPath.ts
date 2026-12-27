type Target = {
  entityId?: unknown;
  conversationId?: unknown;
  eventId?: unknown;
  announcementId?: unknown;
};

function id(value: unknown) {
  const text = String(value ?? '');
  return /^[a-f\d]{24}$/i.test(text) ? text : '';
}

// Only construct portal-owned routes. Never forward a URL from a notification payload.
export function playerNotificationPath(type: string, target: Target): string {
  const entity = id(target.entityId);
  const conversation = id(target.conversationId);
  const event = id(target.eventId);
  const announcement = id(target.announcementId);
  switch (type) {
    case 'signing.athlete.approved':
    case 'signing.athlete.rejected':
      return '/signings';
    case 'message':
      return conversation ? '/messages/' + conversation + (entity ? '?message=' + entity : '') : '/messages';
    case 'post.comment':
    case 'post.reaction':
      return entity ? '/feed/' + entity + (type === 'post.comment' && event ? '?comment=' + event : '') : '/feed';
    case 'scout_review':
      return entity ? '/scouting/reviews/' + entity : '/scouting';
    case 'scout_report':
      return entity ? '/scouting/reports/' + entity : '/scouting';
    case 'support':
      return entity ? '/account_details/support/' + entity + (event ? '#reply-' + event : '') : '/account_details/support';
    case 'agent.representation.invited':
      return '/representation' + (entity ? '?invite=' + entity : '');
    case 'agent.athlete-resume.updated':
      return '/resume';
    case 'athlete.espnImportFailed':
      return '/account_details/support';
    case 'athlete.contact.viewed':
    case 'profile.completion':
    case 'athlete.profilePopulated':
    case 'agent.athlete-profile.updated':
      return '/account_details/profile';
    case 'athlete.view.recorded':
    case 'profile.view.recorded':
      return '/#profile-views';
    case 'user.passwordUpdated':
      return '/account_details#change-password';
    case 'payment':
    case 'account':
      return entity ? '/billing#payment-' + entity : '/billing#payment-history';
    case 'billing':
      return '/billing';
    case 'system.alert':
      return announcement ? '/notifications?announcement=' + announcement : '/notifications';
    default:
      return '/notifications';
  }
}
