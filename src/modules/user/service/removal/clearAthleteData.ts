import mongoose, { ClientSession, Types } from 'mongoose';
import { archiveAthleteThreads } from '../../../messaging/handlers/DeletedConversationArchive';

type Id = Types.ObjectId;

export const personalPosts = (user: Id, athlete: Id) => ({
  'profile.type': { $nin: ['team', 'TeamProfile'] },
  authorId: { $not: /^team:/ },
  $or: [{ 'profile.id': { $in: [athlete, String(athlete)] } }, { userId: { $in: [user, String(user)] } }, { authorId: 'user:' + user }],
});

// All writes use the caller's transaction, including the move to the private archive.
// Native filters preserve historical string IDs alongside ObjectIds and skip model hooks.
export async function clearAthleteData(user: Id, athlete: Id, email: string, session: ClientSession) {
  const db = mongoose.connection.db!;
  const options = { session };
  const refs = [user, athlete, String(user), String(athlete)];
  const erase = (name: string, filter: Record<string, unknown>) => db.collection(name).deleteMany(filter, options);
  const postFilter = personalPosts(user, athlete);
  const posts = await db.collection('posts').distinct('_id', postFilter, options);
  const archived = await archiveAthleteThreads(athlete, session);
  const related = [...refs, ...posts, ...archived, ...posts.map(String), ...archived.map(String)];

  await erase('activities', { $or: [
    { actorId: { $in: ['user:' + user, 'athlete:' + athlete, 'user:' + athlete] } },
    { 'object.id': { $in: related } },
  ] });
  for (const [collection, counter] of Object.entries({
    postcomments: 'comments', postreactions: 'reactions', postshares: 'shares', postviews: 'views',
  })) {
    const interactions = db.collection(collection);
    const authored = { userId: user, 'profile.type': { $nin: ['TeamProfile', 'team'] } };
    const counts = await interactions.aggregate([
      { $match: { ...authored, isDeleted: { $ne: true }, postId: { $nin: posts } } },
      { $group: { _id: '$postId', count: { $sum: 1 } } },
    ], options).toArray();
    for (const row of counts) {
      const field = 'counts.' + counter;
      await db.collection('posts').updateOne({ _id: row._id }, [
        { $set: { [field]: { $max: [0, { $subtract: ['$' + field, row.count] }] } } },
      ], options);
    }
    await erase(collection, { $or: [authored, { postId: { $in: posts } }, { repostId: { $in: posts } }] });
  }
  await erase('posts', postFilter);
  const mentions = ['user:' + user, 'athlete:' + athlete, 'user:' + athlete];
  await db.collection<{ mentions: string[] }>('posts').updateMany({ mentions: { $in: mentions } },
    { $pull: { mentions: { $in: mentions } } }, options);
  const tickets = await db.collection('supports').distinct('_id', { requester: user }, options);
  await erase('supportmessages', { $or: [{ user }, { ticket: { $in: tickets } }] });
  await erase('supports', { requester: user });
  await erase('apikeys', { user });
  await erase('sponsorfeedimpressionstates', { _id: { $regex: '^' + String(user) + ':' } });
  await erase('subscriptions', { $or: [{ 'subscriber.profileId': athlete }, { 'target.profileId': athlete }] });
  await erase('eventregistrations', { $or: [{ userId: user }, { 'profileId.id': athlete }, { 'profile.id': athlete }] });
  await erase('signings', { athlete });
  await erase('resumeprofiles', { 'owner.ref': { $in: refs } });
  await erase('jobapplications', { applicant: { $in: refs } });
  await erase('agentathleteassignments', { $or: [{ athleteProfile: athlete }, { athleteUser: user }] });
  await erase('managed_athlete_outbox_events', { $or: [
    { 'payload.userTo': user }, { 'payload.userFrom': user }, { 'payload.entityId': { $in: refs } },
  ] });
  await erase('athleteteaminterests', { athleteProfile: athlete });
  await erase('interestquotausages', { athleteProfile: athlete });
  await erase('profile_views', { $or: [{ subjectProfileId: athlete }, { viewerUserId: user }, { viewerProfileId: athlete }] });
  await erase('profile_view_milestone_deliveries', { $or: [{ subjectProfileId: athlete }, { ownerUserId: user }] });
  await erase('notifications', { $or: [{ userTo: user }, { userFrom: user }, { entityId: { $in: related } }] });
  await erase('claims', { $or: [{ user }, { profile: athlete }] });
  await erase('tokens', { $or: [{ user }, { email }] });
  for (const name of ['sign_in_logs', 'auth_activity_logs', 'sponsorfeedevents']) {
    await erase(name, { userId: { $in: [user, String(user)] } });
  }

  const reviews = await db.collection('scoutreviews').distinct('_id', { athleteId: athlete }, options);
  await erase('scoutitemfeedbacks', { reviewId: { $in: reviews } });
  for (const name of ['scoutreviews', 'scoutreports', 'scoutportfolios', 'scoutportfolioitems',
    'scoutsubmitteditems', 'scoutsubmissions', 'scoutportfolioassets']) {
    await erase(name, { athleteId: athlete });
  }
  await db.collection<{ linkedUsers: { user: Id }[]; favoritedAthletes: Id[] }>('teamprofiles').updateMany({ $or: [{ 'linkedUsers.user': user }, { favoritedAthletes: athlete }] },
    { $pull: { linkedUsers: { user }, favoritedAthletes: athlete } }, options);
  await db.collection<{ favoritedAthletes: Id[] }>('scoutprofiles').updateMany({ favoritedAthletes: athlete },
    { $pull: { favoritedAthletes: athlete } }, options);
  await db.collection<{ results: Id[]; scoredResults: { athlete: Id }[] }>('searchreports').updateMany({ $or: [{ results: athlete }, { 'scoredResults.athlete': athlete }] },
    { $pull: { results: athlete, scoredResults: { athlete } } }, options);
}
