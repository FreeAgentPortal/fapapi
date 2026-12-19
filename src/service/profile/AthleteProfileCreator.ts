// services/profiles/AthleteProfileCreator.ts
import { ProfileCreator } from '../../interface/ProfileCreator';
import AthleteService from '../../modules/profiles/athlete/service/AthleteService';

export class AthleteProfileCreator implements ProfileCreator {
  async createProfile(userId: string, profileData: any) {
    const athleteService = new AthleteService();
    // Never reserve the unique ESPN ID until the lookup and merge succeed.
    const { espnId, espnid, espnConfirmed, _id, ...fields } = profileData;
    const profile = await athleteService.createProfile(userId, fields);
    const profileId = profile._id as unknown as string;
    const input = espnId ?? espnid;
    if (espnConfirmed !== true || input == null || (typeof input === 'string' && !input.trim())) {
      return { profileId };
    }

    const ownerId = profile.userId;
    return {
      profileId,
      afterRegistration: () => athleteService.importRegistrationEspn(String(profileId), ownerId, input),
    };
  }
}
