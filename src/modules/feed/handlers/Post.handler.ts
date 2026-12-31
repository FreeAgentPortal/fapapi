import { Post, PostModel } from '../model/Post.model';
import { CRUDHandler, PaginationOptions } from '../../../utils/baseCRUD';
import { processPostData } from '../util/extractPostMetadata';
import { ActivityInflationHandler } from './ActivityInflation.handler';
import { fetchPostLinkPreview } from '../util/fetchPostLinkPreview';
import { visiblePost } from '../util/postVisibility';

export class PostHandler extends CRUDHandler<Post> {
  private inflationHandler = new ActivityInflationHandler();

  constructor() {
    super(PostModel);
  }

  async fetch(id: string): Promise<any | null> {
    const post = await super.fetchScoped(id, visiblePost(false));
    if (post) await this.inflationHandler.inflateObjectProfiles([post]);
    return post;
  }

  async fetchAll(options: PaginationOptions): Promise<{ entries: Post[]; metadata: any[] }[]> {
    const results = await super.fetchAll({ ...options, filters: [...options.filters, visiblePost(true)] });
    for (const result of results) {
      // Aggregation bypasses the schema's select:false projection.
      for (const post of result.entries) {
        delete post.activityIds;
        delete post.pendingReportCount;
        delete post.reportEscalation;
      }
      await this.inflationHandler.inflateObjectProfiles(result.entries);
    }
    return results;
  }

  async beforeCreate(data: any): Promise<void> {
    // Process the post data to extract hashtags, mentions, etc.
    const processedData = processPostData(data);

    // Apply processed data back to the original data object
    Object.assign(data, processedData);

    // Derive previews on the server; never trust metadata supplied by a client.
    data.links = await fetchPostLinkPreview(data.body, data.media);

    // Ensure required fields have defaults
    data.userId = data.user;
    data.visibility = data.visibility || 'public';
    data.allowComments = data.allowComments ?? true;
    data.isEdited = false;
    data.isDeleted = false;
    data.counts = {
      reactions: 0,
      comments: 0,
      shares: 0,
      views: 0,
    };
  }

  async beforeUpdate(id: string, data: any): Promise<void> {
    // Metadata remains server-owned. Remove dotted updates as well as the array.
    for (const key of Object.keys(data)) {
      if (key === 'links' || key.startsWith('links.')) delete data[key];
    }
    if ('body' in data || 'media' in data || Object.keys(data).some((key) => key.startsWith('media.'))) {
      // Editing content invalidates the saved preview. Creation is the only fetch path.
      data.links = [];
    }
  }
}
