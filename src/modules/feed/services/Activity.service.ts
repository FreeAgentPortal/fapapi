import { Request, Response } from 'express';
import { ErrorUtil } from '../../../middleware/ErrorUtil';
import { postCollection } from '../util/postVisibility';
import { AuthenticatedRequest } from '../../../types/AuthenticatedRequest';
import { AdvFilters } from '../../../utils/advFilter/AdvFilters';
import { CRUDService } from '../../../utils/baseCRUD';
import { ActivityHandler } from '../handlers/Activity.handler';
import error from '../../../middleware/error';
import logger from '../../../utils/logger';

export class ActivityService extends CRUDService {
  protected resourceScope(req: AuthenticatedRequest) {
    if (req.method === 'PUT') return { 'object.collection': { $not: postCollection } };
  }

  // Post activities are produced only by the server. Raw activity endpoints
  // must not repoint, create or detach their references.
  protected async beforeCreate(data: any) {
    if (data._id !== undefined || typeof data.object?.collection !== 'string' || postCollection.test(data.object.collection.trim())
      || Object.keys(data).some(key => key.startsWith('object.')) || data.idempotencyKey?.startsWith?.('post.created:')) {
      throw new ErrorUtil('Use the post endpoint to publish posts.', 400);
    }
  }

  protected async beforeUpdate(_id: string, data: any) {
    if (Object.keys(data).some(key => !['summary', 'thumbUrl', 'sport', 'tags', 'visibility'].includes(key))) {
      throw new ErrorUtil('Activity references cannot be edited.', 400);
    }
  }

  constructor() {
    super(ActivityHandler);
    this.queryKeys = ['actorId', 'summary', 'sport', 'tags', 'verb'];
  }

  public getResources = async (req: Request, res: Response): Promise<Response> => {
    try {
      this.ensureAuthenticated(req as AuthenticatedRequest, 'getResources');
      const pageSize = Number(req.query?.pageLimit) || 10;
      const page = Number(req.query?.pageNumber) || 1;

      // Generate the keyword query
      const keywordQuery = AdvFilters.query(this.queryKeys, req.query?.keyword as string);

      // Generate the filter options for inclusion if provided
      const filterIncludeOptions = AdvFilters.filter(req.query?.includeOptions as string);

      // Construct the `$or` array conditionally
      const orConditions = [
        ...(Object.keys(keywordQuery[0]).length > 0 ? keywordQuery : []),
        ...(Array.isArray(filterIncludeOptions) && filterIncludeOptions.length > 0 && Object.keys(filterIncludeOptions[0]).length > 0 ? filterIncludeOptions : []),
      ];

      const paginationOptions = {
        filters: AdvFilters.filter(req.query?.filterOptions as string),
        sort: AdvFilters.sort((req.query?.sortOptions as string) || '-createdAt'),
        query: orConditions,
        page,
        limit: pageSize,
      };

      await this.beforeFetchAll(paginationOptions);

      // Extract userId if authenticated
      const userId = (req as AuthenticatedRequest).user?._id?.toString();

      // Call ActivityHandler's fetchAll with userId
      const [result] = await this.handler.fetchAll(paginationOptions, userId);

      await this.afterFetchAll(result);

      return res.status(200).json({
        success: true,
        payload: [...result.entries],
        metadata: {
          page,
          pages: Math.ceil(result.metadata[0]?.totalCount / pageSize) || 0,
          totalCount: result.metadata[0]?.totalCount || 0,
          prevPage: page - 1,
          nextPage: page + 1,
        },
      });
    } catch (err) {
      logger.error({ err, query: req.query }, '[ActivityService] Failed to get activities.');
      return error(err, req, res);
    }
  };
  public getResource = async (req: Request, res: Response): Promise<Response> => {
    try {
      this.ensureAuthenticated(req as AuthenticatedRequest, 'getResource');
      const { id } = req.params;
      // Extract userId if authenticated
      const userId = (req as AuthenticatedRequest).user?._id?.toString();

      const activity = await this.handler.fetch(id, userId);

      if (!activity) return res.status(404).json({ success: false, message: 'Activity unavailable.' });
      return res.status(200).json({
        success: true,
        payload: activity,
      });
    } catch (err) {
      logger.error({ err, activityId: req.params.id }, '[ActivityService] Failed to get activity.');
      return error(err, req, res);
    }
  };
}
