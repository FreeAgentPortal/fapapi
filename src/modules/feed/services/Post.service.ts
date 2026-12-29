import { NextFunction, Response } from 'express';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import asyncHandler from '../../../middleware/asyncHandler';
import { CRUDService } from '../../../utils/baseCRUD';
import { authorScope } from '../handlers/PostModeration.handler';
import { PostHandler } from '../handlers/Post.handler';
import { ActivityClient } from '../util/ActivityClient';
import { mapPostCreated } from '../util/mapPostCreated';

export class PostService extends CRUDService {
  protected resourceScope(req: AuthenticatedRequest) {
    if (req.method === 'PUT') return authorScope(req);
  }

  public bindAuthor = asyncHandler(async (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    // Explicitly allow author-editable fields only, including on dotted updates.
    const fields = ['body', 'media', 'visibility', 'allowComments', 'sport', 'hashtags', 'mentions'];
    if (req.method === 'POST') fields.push('profile', 'authorId');
    req.body = Object.fromEntries(Object.entries(req.body ?? {}).filter(([key]) => fields.includes(key)));
    if (req.method === 'POST' && req.imposter) {
      const { teamId, actorId } = req.imposter;
      Object.assign(req.body, { user: actorId, authorId: 'team:' + teamId, profile: { type: 'team', id: teamId } });
    }
    next();
  });

  constructor() {
    super(PostHandler);
    this.requiresAuth = {
      create: true,
      updateResource: true,
    };
    this.queryKeys = ['authorId', 'body'];
  }

  protected async afterCreate(doc: any): Promise<void> {
    const input = mapPostCreated(doc);
    if (input) await ActivityClient.publish(input);
  }

  protected async afterUpdate(doc: any | null): Promise<void> {
    if (doc) await this.afterCreate(doc);
  }
}
