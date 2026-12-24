import mongoose, { Model } from 'mongoose';
import asyncHandler from '../middleware/asyncHandler';
import { AuthenticatedRequest } from '../types/AuthenticatedRequest';
import { Request, Response } from 'express';
import { ErrorUtil } from '../middleware/ErrorUtil';
import error from '../middleware/error';
import { AdvFilters } from './advFilter/AdvFilters';

export interface PaginationOptions {
  filters: Array<object>;
  sort: Record<string, 1 | -1>;
  query: Array<object>;
  page: number;
  limit: number;
}

export class CRUDHandler<T extends mongoose.Document> {
  protected Schema: Model<T>;

  constructor(schema: Model<T>) {
    this.Schema = schema;
  }

  async create(data: any): Promise<T> {
    await this.beforeCreate(data);
    const result = await this.Schema.create(data);
    await this.afterCreate(result);
    return result;
  }

  async fetchAll(options: PaginationOptions): Promise<{ entries: T[]; metadata: any[] }[]> {
    return await this.Schema.aggregate([
      {
        $match: {
          $and: [...options.filters],
          ...(options.query?.length > 0 && { $or: options.query }),
        },
      },
      {
        $sort: options.sort ?? { createdAt: -1 },
      },
      {
        $facet: {
          metadata: [{ $count: 'totalCount' }, { $addFields: { page: options.page, limit: options.limit } }],
          entries: [{ $skip: (options.page - 1) * options.limit }, { $limit: options.limit }],
        },
      },
    ]);
  }

  async fetch(id: string): Promise<any | null> {
    return this.fetchScoped(id, {});
  }

  async fetchScoped(id: string, scope: object): Promise<any | null> {
    return this.Schema.findOne({ _id: id, ...scope }).lean();
  }

  async update(id: string, data: any, scope?: object): Promise<T | null> {
    await this.beforeUpdate(id, data);
    // Wrap updates in $set for safety - ensures partial updates
    // This prevents accidental document replacement
    const updateData = { $set: data };
    const options = { returnDocument: 'after' as const, runValidators: true };
    const updated = scope
      ? await this.Schema.findOneAndUpdate({ _id: id, ...scope }, updateData, options)
      : await this.Schema.findByIdAndUpdate(id, updateData, options);
    if (scope && !updated) throw new ErrorUtil('Resource unavailable for this team.', 403);
    await this.afterUpdate(updated);
    return updated;
  }

  async delete(id: string, scope?: object): Promise<{ success: boolean }> {
    await this.beforeDelete(id);
    const result = scope
      ? await this.Schema.findOneAndDelete({ _id: id, ...scope })
      : await this.Schema.findByIdAndDelete(id);
    if (scope && !result) throw new ErrorUtil('Resource unavailable for this team.', 403);
    await this.afterDelete(result);
    return { success: true };
  }

  // === HOOK POINTS ===

  protected async beforeCreate(data: any): Promise<void> {}
  protected async afterCreate(doc: T): Promise<void> {}

  protected async beforeUpdate(id: string, data: any): Promise<void> {}
  protected async afterUpdate(doc: T | null): Promise<void> {}

  protected async beforeDelete(id: string): Promise<void> {}
  protected async afterDelete(doc: T | null): Promise<void> {}
}

export abstract class CRUDService {
  // handler field will be of a Hanlder Type Class that is responsible for extending the CRUDHandler
  protected handler: any;

  constructor(Handler: new (...args: any[]) => CRUDHandler<any>) {
    this.handler = new Handler();
  }
  /**
   * Override this in child class to mark methods requiring authentication.
   */
  protected requiresAuth: Partial<Record<keyof CRUDService, boolean>> & Record<string, boolean> = {};
  /**
   * Override this in child class to define query keys for filtering in fetchall methods.
   */
  protected queryKeys: string[] = [];

  // Compute server-owned predicates per request. Services are shared across tabs.
  protected resourceScope(_req: AuthenticatedRequest): object | undefined {
    return undefined;
  }

  protected scopedFilters: string[] = [];

  private isAuthRequired(method: keyof CRUDService | string): boolean {
    return this.requiresAuth[method] ?? false;
  }

  protected ensureAuthenticated(req: AuthenticatedRequest, method: keyof CRUDService) {
    if (this.isAuthRequired(method) && !req.user) {
      throw new Error('Unauthorized: Authentication required');
    }
  }
  public create = asyncHandler(async (req: Request, res: Response): Promise<Response> => {
    try {
      this.ensureAuthenticated(req as AuthenticatedRequest, 'create');
      let data = { ...req.body };
      if ('user' in req && req.user && typeof req.user === 'object' && '_id' in req.user) {
        if (!data.user) {
          data = { ...data, user: (req.user as any)._id };
        }
      }
      await this.beforeCreate(data);
      const result = await this.handler.create(data);
      await this.afterCreate(result);
      return res.status(201).json({ success: true });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  });
  public getResource = async (req: Request, res: Response): Promise<Response> => {
    try {
      this.ensureAuthenticated(req as AuthenticatedRequest, 'getResource');
      await this.beforeFetch(req.params.id);
      const scope = this.resourceScope(req as AuthenticatedRequest);
      const result = scope
        ? await this.handler.fetchScoped(req.params.id, scope)
        : await this.handler.fetch(req.params.id);
      await this.afterFetch(result);
      if (!result) {
        return res.status(404).json({ message: 'Resource Not found' });
      }
      return res.status(200).json({
        success: true,
        payload: {
          ...result,
        },
      });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  };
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
        ...(Array.isArray(filterIncludeOptions) && filterIncludeOptions.length > 0 && Object.keys(filterIncludeOptions[0]).length > 0 ? filterIncludeOptions : []), // Only include if there are filters
      ];

      const scope = this.resourceScope(req as AuthenticatedRequest);
      const rawFilters = req.query?.filterOptions as string;
      const filters = scope
        ? (typeof rawFilters === 'string' ? rawFilters : '').split('|')
            .filter(filter => this.scopedFilters.includes(filter.split(';')[0])).join('|')
        : rawFilters;
      const options = {
        filters: [...AdvFilters.filter(filters), ...(scope ? [scope] : [])],
        sort: AdvFilters.sort((req.query?.sortOptions as string) || '-createdAt'),
        query: orConditions,
        page,
        limit: pageSize,
      };
      await this.beforeFetchAll(options);
      const [result] = await this.handler.fetchAll(options);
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
      console.error(err);
      return error(err, req, res);
    }
  };
  public updateResource = async (req: Request, res: Response): Promise<Response> => {
    try {
      this.ensureAuthenticated(req as AuthenticatedRequest, 'updateResource');
      await this.beforeUpdate(req.params.id, req.body);
      const scope = this.resourceScope(req as AuthenticatedRequest);
      const result = scope
        ? await this.handler.update(req.params.id, req.body, scope)
        : await this.handler.update(req.params.id, req.body);
      await this.afterUpdate(result);
      return res.status(201).json({ success: true });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  };
  public removeResource = async (req: Request, res: Response): Promise<Response> => {
    try {
      this.ensureAuthenticated(req as AuthenticatedRequest, 'removeResource');
      await this.beforeDelete(req.params.id);
      const scope = this.resourceScope(req as AuthenticatedRequest);
      const result = scope
        ? await this.handler.delete(req.params.id, scope)
        : await this.handler.delete(req.params.id);
      await this.afterDelete(result);
      return res.status(201).json({ success: true });
    } catch (err) {
      console.error(err);
      return error(err, req, res);
    }
  };

  // helper methods for CRUD operations before/after hooks
  protected async beforeCreate(data: any): Promise<void> {}
  protected async afterCreate(doc: any): Promise<void> {}
  protected async beforeUpdate(id: string, data: any): Promise<void> {}
  protected async afterUpdate(doc: any | null): Promise<void> {}
  protected async beforeDelete(id: string): Promise<void> {}
  protected async afterDelete(doc: any | null): Promise<void> {}
  protected async beforeFetchAll(options: PaginationOptions): Promise<void> {}
  protected async afterFetchAll(result: any[]): Promise<void> {}
  protected async beforeFetch(id: string): Promise<void> {}
  protected async afterFetch(doc: any | null): Promise<void> {}
}
