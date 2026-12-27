import { PipelineStage, Types } from 'mongoose';
import { CRUDHandler } from '../../../utils/baseCRUD';
import { ISigning, SigningModel, SigningStatus } from '../model/Signing.model';

interface SigningList {
  admin: boolean;
  signingId?: string;
  status?: SigningStatus;
  keyword: string;
  page: number;
  limit: number;
}

export class SigningHandler extends CRUDHandler<ISigning> {
  constructor() {
    super(SigningModel);
  }

  async submissions(role: 'team' | 'athlete', profileId: string, page: number, status?: SigningStatus) {
    // Only reports filed from this profile. The other party's unverified claims are private.
    const scope = { submittedByRole: role, [role]: profileId };
    const filter = status ? { ...scope, status } : scope;
    const limit = 10;
    const [payload, totalCount] = await Promise.all([
      this.Schema.find(filter)
        .select('athlete team status signedDate createdAt')
        .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit)
        .populate('athlete', 'fullName').populate('team', 'name').lean(),
      this.Schema.countDocuments(filter),
    ]);
    return { payload, metadata: { page, pages: Math.ceil(totalCount / limit), totalCount } };
  }

  async list({ admin, signingId, status, keyword, page, limit }: SigningList) {
    // Signings predating review were entered by staff and are already published.
    const visibility = admin ? status : 'approved';
    const match = visibility === 'approved'
      ? { $or: [{ status: 'approved' }, { status: { $exists: false } }] }
      : visibility ? { status: visibility } : {};

    const pipeline: PipelineStage[] = [{ $match: {
      ...match, ...(admin && signingId && { _id: new Types.ObjectId(signingId) }),
    } }];
    if (visibility === 'approved') {
      // A report approved today should appear first even if it waited in the queue.
      pipeline.push(
        { $set: { publishedAt: { $ifNull: ['$reviewedAt', '$createdAt'] } } },
        { $sort: { publishedAt: -1, _id: -1 } },
        { $unset: 'publishedAt' }
      );
    } else {
      pipeline.push({ $sort: { createdAt: -1, _id: -1 } });
    }

    const profiles: PipelineStage.FacetPipelineStage[] = [
      { $lookup: {
        from: 'athleteprofiles', localField: 'athlete', foreignField: '_id', as: 'athlete',
        pipeline: [{ $project: { fullName: 1, profileImageUrl: 1, 'positions.abbreviation': 1, 'positions.name': 1 } }],
      } },
      { $unwind: { path: '$athlete', preserveNullAndEmptyArrays: admin } },
      { $lookup: {
        from: 'teamprofiles', localField: 'team', foreignField: '_id', as: 'team',
        pipeline: [{ $project: { name: 1, logoUrl: 1 } }],
      } },
      { $unwind: { path: '$team', preserveNullAndEmptyArrays: admin } },
    ];

    // Filter missing public profiles and search by name before counting results.
    if (!admin || keyword) pipeline.push(...profiles);
    if (admin && keyword) {
      const pattern = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      pipeline.push({ $match: { $or: [{ 'athlete.fullName': pattern }, { 'team.name': pattern }] } });
    }

    const entries: PipelineStage.FacetPipelineStage[] = [
      { $skip: (page - 1) * limit },
      { $limit: limit },
    ];
    if (admin) {
      if (!keyword) entries.push(...profiles);
      entries.push(
        { $set: {
          status: { $ifNull: ['$status', 'approved'] },
          submittedByRole: { $ifNull: ['$submittedByRole', 'admin'] },
        } },
        { $lookup: {
          from: 'admins', localField: 'admin', foreignField: '_id', as: 'admin',
          pipeline: [
            { $lookup: {
              from: 'users', localField: 'user', foreignField: '_id', as: 'user',
              pipeline: [{ $project: { fullName: 1 } }],
            } },
            { $unwind: '$user' },
            { $project: { user: 1 } },
          ],
        } },
        { $unwind: { path: '$admin', preserveNullAndEmptyArrays: true } }
      );
    } else {
      entries.push({ $project: { athlete: 1, team: 1, signedDate: 1, createdAt: 1, updatedAt: 1 } });
    }
    pipeline.push({ $facet: { metadata: [{ $count: 'totalCount' }], entries } });
    const [result] = await this.Schema.aggregate(pipeline);
    const totalCount = result.metadata[0]?.totalCount ?? 0;
    return {
      payload: result.entries,
      metadata: { page, pages: Math.ceil(totalCount / limit), totalCount, prevPage: page - 1, nextPage: page + 1 },
    };
  }
}
