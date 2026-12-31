import { ordinaryOnly, passive, teamRoutes } from '../../auth/imposter/policy';
import { PostInteractionService } from '../services/PostInteraction.service';
import { requireVisibleActivity } from '../handlers/PostAccess.handler';
import { submitReport } from '../handlers/PostReport.handler';
import CommentInteractionService from '../services/CommentInteraction.service';

export function registerInteractions(team: ReturnType<typeof teamRoutes>) {
  team.use('/:postId/:interaction', requireVisibleActivity);
  team.post('/:postId/reports', ordinaryOnly, submitReport);
  const service = new PostInteractionService();
  const commentService = new CommentInteractionService();

  // ========== REACTION ROUTES ==========

  /**
   * @route   POST /api/v1/feed/post/:postId/reactions
   * @desc    Add or update a reaction to a post
   * @access  Private
   * @body    { reactionType: 'like' | 'love' | 'fire' | 'clap' | 'trophy' }
   */
  team.post('/:postId/reactions', service.addReaction);

  /**
   * @route   DELETE /api/v1/feed/post/:postId/reactions
   * @desc    Remove current user's reaction from a post
   * @access  Private
   */
  team.delete('/:postId/reactions', service.removeReaction);

  /**
   * @route   GET /api/v1/feed/post/:postId/reactions/me
   * @desc    Check if current user has reacted to a post
   * @access  Private
   */
  team.get('/:postId/reactions/me', service.getMyReaction);

  /**
   * @route   GET /api/v1/feed/post/:postId/reactions
   * @desc    Get all reactions for a post (paginated)
   * @access  Private
   * @query   limit, skip
   */
  team.get('/:postId/reactions', service.getPostReactions);

  /**
   * @route   GET /api/v1/feed/post/:postId/reactions/breakdown
   * @desc    Get reaction breakdown by type
   * @access  Private
   */
  team.get('/:postId/reactions/breakdown', service.getReactionBreakdown);

  // ========== VIEW ROUTES ==========

  /**
   * @route   POST /api/v1/feed/post/:postId/view
   * @desc    Record a view for a post
   * @access  Private
   * @body    { viewDurationMs?: number }
   */
  team.post('/:postId/view', passive, service.recordView);

  // ========== SHARE ROUTES ==========

  /**
   * @route   POST /api/v1/feed/post/:postId/shares
   * @desc    Record a share for a post
   * @access  Private
   * @body    { shareType: 'repost' | 'link' | 'external', repostId?: string }
   */
  team.post('/:postId/shares', service.recordShare);

  // ========== COMMENT ROUTES ==========

  /**
   * @route   GET /api/v1/feed/post/:postId/comments
   * @desc    Get all comments for a post (paginated)
   * @access  Private
   * @query   page, limit
   */
  team.get('/:postId/comments', commentService.getResources);

  /**
   * @route   POST /api/v1/feed/post/:postId/comments
   * @desc    Add a comment to a post
   * @access  Private
   * @body    { content: string, profileId: string }
   */
  team.post('/:postId/comments', commentService.createComment);

  /**
   * @route   GET /api/v1/feed/post/:postId/comments/:commentId
   * @desc    Get a single comment
   * @access  Private
   */
  team.get('/:postId/comments/:commentId', commentService.getComment);

  /**
   * @route   PUT /api/v1/feed/post/:postId/comments/:commentId
   * @desc    Update a comment (owner only)
   * @access  Private
   * @body    { content: string }
   */
  team.put('/:postId/comments/:commentId', commentService.updateComment);

  /**
   * @route   DELETE /api/v1/feed/post/:postId/comments/:commentId
   * @desc    Delete a comment (owner only)
   * @access  Private
   */
  team.delete('/:postId/comments/:commentId', commentService.deleteComment);

  team.post('/:postId/comments/:commentId/reports', ordinaryOnly, submitReport);
  team.post('/:postId/comments/:commentId/flag', ordinaryOnly, submitReport);
}
