import type { ToolDefinition } from '../types.js';
import { jsonResult } from '../types.js';
import { scanOutboundFilePaths, scanOutboundText } from '../../security/secret-guard.js';
import { loadLocalImages } from '../../utils/image-loader.js';
import {
  classifyThrownError,
  makeErrorInfo,
  parseExtensionErrorCode,
} from './error-codes.js';
import {
  fbCheckSessionInputSchema,
  fbCheckSessionOutputSchema,
  fbPostProfileInputSchema,
  fbPostProfileOutputSchema,
  fbPostGroupInputSchema,
  fbPostGroupOutputSchema,
  fbPostGroupsBatchInputSchema,
  fbPostGroupsBatchOutputSchema,
  fbPostMarketplaceInputSchema,
  fbPostMarketplaceOutputSchema,
} from './schemas.js';

function nowIso(): string {
  return new Date().toISOString();
}

function randomDelayMs(minSec: number, maxSec: number): number {
  const low = Math.min(minSec, maxSec);
  const high = Math.max(minSec, maxSec);
  return Math.floor((low + Math.random() * (high - low)) * 1000);
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================================
// 1. fb_check_session
// ============================================================================
export const fbCheckSessionTool: ToolDefinition = {
  name: 'fb_check_session',
  description:
    'Check Chrome extension connection and Facebook login/checkpoint status. Call FIRST before posting.',
  inputSchema: fbCheckSessionInputSchema,
  outputSchema: fbCheckSessionOutputSchema,
  async handler(bridge, rawParams) {
    try {
      const params = fbCheckSessionInputSchema.parse(rawParams);
      if (!bridge.isConnected()) {
        try {
          await bridge.waitForConnection(4_000);
        } catch {
          return jsonResult(
            {
              status: 'extension_disconnected',
              warning:
                'Chrome extension is not connected to localhost WebSocket. Open Chrome and make sure the FB Poster MCP extension is enabled.',
              error: 'Chrome extension not connected.',
              ...makeErrorInfo('EXTENSION_DISCONNECTED'),
              checked_at: nowIso(),
            },
            true,
          );
        }
      }

      const res = (await bridge.callTool('fb_check_session', {
        open_if_missing: params.open_if_missing,
      })) as Record<string, unknown>;

      const status = (res.status as 'logged_in' | 'logged_out' | 'checkpoint') || 'logged_out';
      const isErr = status !== 'logged_in';
      const errFields = isErr
        ? makeErrorInfo(
            parseExtensionErrorCode(
              res.error_code,
              status === 'checkpoint' ? 'FB_CHECKPOINT_OR_RESTRICTED' : 'FB_NOT_LOGGED_IN',
            ),
          )
        : {};

      return jsonResult(
        {
          status,
          ...(res.account_name ? { account_name: String(res.account_name) } : {}),
          ...(res.current_url ? { current_url: String(res.current_url) } : {}),
          ...(res.warning ? { warning: String(res.warning) } : {}),
          ...errFields,
          checked_at: nowIso(),
        },
        isErr,
      );
    } catch (err) {
      const classified = classifyThrownError(err);
      return jsonResult(
        {
          status:
            classified.error_code === 'EXTENSION_DISCONNECTED'
              ? 'extension_disconnected'
              : 'logged_out',
          ...classified,
          checked_at: nowIso(),
        },
        true,
      );
    }
  },
};

// ============================================================================
// 2. fb_post_profile
// ============================================================================
export const fbPostProfileTool: ToolDefinition = {
  name: 'fb_post_profile',
  description:
    'Post text and optional local images (<=10) to personal Facebook timeline (/me) on real Chrome. Default auto_submit=false (draft for review); set true only when user confirms. Blocks secrets/credentials.',
  inputSchema: fbPostProfileInputSchema,
  outputSchema: fbPostProfileOutputSchema,
  async handler(bridge, rawParams) {
    const targetUrl = 'https://www.facebook.com/me';
    try {
      const params = fbPostProfileInputSchema.parse(rawParams);

      const textScan = scanOutboundText({ content: params.content });
      if (!textScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            target_url: targetUrl,
            images_attached: 0,
            matched_rules: textScan.matchedRules,
            error: textScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            timestamp: nowIso(),
          },
          true,
        );
      }

      const fileScan = scanOutboundFilePaths(params.image_paths);
      if (!fileScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            target_url: targetUrl,
            images_attached: 0,
            matched_rules: fileScan.matchedRules,
            error: fileScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            timestamp: nowIso(),
          },
          true,
        );
      }

      const images = await loadLocalImages(params.image_paths, 10);

      const res = (await bridge.callTool('fb_post_profile', {
        target_url: targetUrl,
        content: params.content,
        images,
        auto_submit: params.auto_submit,
      })) as Record<string, unknown>;

      const status = (res.status as 'published' | 'draft_ready' | 'checkpoint' | 'error') || 'error';
      const isErr = status === 'error' || status === 'checkpoint';
      const errFields = isErr
        ? makeErrorInfo(
            parseExtensionErrorCode(
              res.error_code,
              status === 'checkpoint' ? 'FB_CHECKPOINT_OR_RESTRICTED' : 'UNKNOWN_ERROR',
            ),
          )
        : {};

      return jsonResult(
        {
          status,
          target_url: String(res.target_url || targetUrl),
          images_attached: Number(res.images_attached ?? images.length),
          ...(res.warning ? { warning: String(res.warning) } : {}),
          ...(res.error ? { error: String(res.error) } : {}),
          ...errFields,
          timestamp: nowIso(),
        },
        isErr,
      );
    } catch (err) {
      const classified = classifyThrownError(err);
      return jsonResult(
        {
          status: 'error',
          target_url: targetUrl,
          images_attached: 0,
          ...classified,
          timestamp: nowIso(),
        },
        true,
      );
    }
  },
};

// ============================================================================
// 3. fb_post_group
// ============================================================================
export const fbPostGroupTool: ToolDefinition = {
  name: 'fb_post_group',
  description:
    'Post text and optional local images (<=10) to 1 Facebook Group URL. Use fb_post_groups_batch for 2+ groups. Default auto_submit=false. Blocks secrets/credentials.',
  inputSchema: fbPostGroupInputSchema,
  outputSchema: fbPostGroupOutputSchema,
  async handler(bridge, rawParams) {
    const rawUrl = typeof rawParams.group_url === 'string' ? rawParams.group_url : '';
    try {
      const params = fbPostGroupInputSchema.parse(rawParams);

      const textScan = scanOutboundText({
        content: params.content,
        first_comment: params.first_comment,
      });
      if (!textScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            group_url: params.group_url,
            images_attached: 0,
            matched_rules: textScan.matchedRules,
            error: textScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            timestamp: nowIso(),
          },
          true,
        );
      }

      const fileScan = scanOutboundFilePaths(params.image_paths);
      if (!fileScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            group_url: params.group_url,
            images_attached: 0,
            matched_rules: fileScan.matchedRules,
            error: fileScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            timestamp: nowIso(),
          },
          true,
        );
      }

      const images = await loadLocalImages(params.image_paths, 10);

      const res = (await bridge.callTool('fb_post_group', {
        group_url: params.group_url,
        content: params.content,
        images,
        first_comment: params.first_comment,
        auto_submit: params.auto_submit,
      })) as Record<string, unknown>;

      const status =
        (res.status as 'published' | 'pending_approval' | 'draft_ready' | 'checkpoint' | 'error') ||
        'error';
      const isErr = status === 'error' || status === 'checkpoint';
      const errFields = isErr
        ? makeErrorInfo(
            parseExtensionErrorCode(
              res.error_code,
              status === 'checkpoint' ? 'FB_CHECKPOINT_OR_RESTRICTED' : 'UNKNOWN_ERROR',
            ),
          )
        : {};

      return jsonResult(
        {
          status,
          group_url: params.group_url,
          images_attached: Number(res.images_attached ?? images.length),
          ...(typeof res.first_comment_posted === 'boolean'
            ? { first_comment_posted: res.first_comment_posted }
            : {}),
          ...(res.warning ? { warning: String(res.warning) } : {}),
          ...(res.error ? { error: String(res.error) } : {}),
          ...errFields,
          timestamp: nowIso(),
        },
        isErr,
      );
    } catch (err) {
      const classified = classifyThrownError(err);
      return jsonResult(
        {
          status: 'error',
          group_url: rawUrl,
          images_attached: 0,
          ...classified,
          timestamp: nowIso(),
        },
        true,
      );
    }
  },
};

// ============================================================================
// 4. fb_post_groups_batch
// ============================================================================
export const fbPostGroupsBatchTool: ToolDefinition = {
  name: 'fb_post_groups_batch',
  description:
    'Cross-post text and optional local images (<=10) across 1-20 Facebook Group URLs in one call with randomized anti-ban delays (45-90s). Halts immediately on checkpoint. Blocks secrets/credentials.',
  inputSchema: fbPostGroupsBatchInputSchema,
  outputSchema: fbPostGroupsBatchOutputSchema,
  async handler(bridge, rawParams) {
    try {
      const params = fbPostGroupsBatchInputSchema.parse(rawParams);

      const textScan = scanOutboundText({ content: params.content });
      if (!textScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            total: params.group_urls.length,
            succeeded: 0,
            failed: params.group_urls.length,
            halted_early: true,
            matched_rules: textScan.matchedRules,
            error: textScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            results: [],
            timestamp: nowIso(),
          },
          true,
        );
      }

      const fileScan = scanOutboundFilePaths(params.image_paths);
      if (!fileScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            total: params.group_urls.length,
            succeeded: 0,
            failed: params.group_urls.length,
            halted_early: true,
            matched_rules: fileScan.matchedRules,
            error: fileScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            results: [],
            timestamp: nowIso(),
          },
          true,
        );
      }

      const images = await loadLocalImages(params.image_paths, 10);
      const results: Array<Record<string, unknown>> = [];

      let succeeded = 0;
      let failed = 0;
      let haltedEarly = false;

      for (let i = 0; i < params.group_urls.length; i++) {
        const groupUrl = params.group_urls[i];
        try {
          const res = (await bridge.callTool('fb_post_group', {
            group_url: groupUrl,
            content: params.content,
            images,
            auto_submit: params.auto_submit,
          })) as Record<string, unknown>;

          const status =
            (res.status as 'published' | 'pending_approval' | 'draft_ready' | 'checkpoint' | 'error') ||
            'error';
          const isErr = status === 'error' || status === 'checkpoint';
          const errFields = isErr
            ? makeErrorInfo(
                parseExtensionErrorCode(
                  res.error_code,
                  status === 'checkpoint' ? 'FB_CHECKPOINT_OR_RESTRICTED' : 'UNKNOWN_ERROR',
                ),
              )
            : {};

          results.push({
            status,
            group_url: groupUrl,
            images_attached: Number(res.images_attached ?? images.length),
            ...(res.warning ? { warning: String(res.warning) } : {}),
            ...(res.error ? { error: String(res.error) } : {}),
            ...errFields,
            timestamp: nowIso(),
          });

          if (status === 'published' || status === 'pending_approval' || status === 'draft_ready') {
            succeeded++;
          } else {
            failed++;
          }

          if (status === 'checkpoint') {
            haltedEarly = true;
            break;
          }
        } catch (err) {
          failed++;
          const classified = classifyThrownError(err);
          results.push({
            status: 'error',
            group_url: groupUrl,
            images_attached: 0,
            ...classified,
            timestamp: nowIso(),
          });
          if (classified.error_code === 'EXTENSION_DISCONNECTED') {
            haltedEarly = true;
            break;
          }
        }

        if (i < params.group_urls.length - 1 && params.auto_submit) {
          const waitMs = randomDelayMs(params.delay_min_sec, params.delay_max_sec);
          console.error(
            `[fb-poster-mcp] Anti-ban delay: waiting ${Math.round(waitMs / 1000)}s before next group...`,
          );
          await sleep(waitMs);
        }
      }

      const batchStatus = haltedEarly
        ? 'partial_halted_checkpoint'
        : succeeded > 0
          ? 'completed'
          : 'error';
      const batchErrFields = haltedEarly
        ? makeErrorInfo('FB_CHECKPOINT_OR_RESTRICTED')
        : batchStatus === 'error'
          ? makeErrorInfo('UNKNOWN_ERROR')
          : {};

      return jsonResult(
        {
          status: batchStatus,
          total: params.group_urls.length,
          succeeded,
          failed,
          halted_early: haltedEarly,
          ...batchErrFields,
          results,
          timestamp: nowIso(),
        },
        batchStatus === 'error' || haltedEarly,
      );
    } catch (err) {
      const classified = classifyThrownError(err);
      return jsonResult(
        {
          status: 'error',
          total: 0,
          succeeded: 0,
          failed: 0,
          halted_early: true,
          ...classified,
          results: [],
          timestamp: nowIso(),
        },
        true,
      );
    }
  },
};

// ============================================================================
// 5. fb_post_marketplace
// ============================================================================
export const fbPostMarketplaceTool: ToolDefinition = {
  name: 'fb_post_marketplace',
  description:
    'Create a Facebook Marketplace listing (/marketplace/create/item) with title, numeric price, description, 1-20 local images, optional category/condition/location. Default auto_submit=false. Blocks secrets/credentials.',
  inputSchema: fbPostMarketplaceInputSchema,
  outputSchema: fbPostMarketplaceOutputSchema,
  async handler(bridge, rawParams) {
    const targetUrl = 'https://www.facebook.com/marketplace/create/item';
    try {
      const params = fbPostMarketplaceInputSchema.parse(rawParams);

      const textScan = scanOutboundText({
        title: params.title,
        description: params.description,
        category: params.category,
        location: params.location,
      });
      if (!textScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            target_url: targetUrl,
            fields_filled: {},
            images_attached: 0,
            matched_rules: textScan.matchedRules,
            error: textScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            timestamp: nowIso(),
          },
          true,
        );
      }

      const fileScan = scanOutboundFilePaths(params.image_paths);
      if (!fileScan.safe) {
        return jsonResult(
          {
            status: 'blocked_sensitive_data',
            target_url: targetUrl,
            fields_filled: {},
            images_attached: 0,
            matched_rules: fileScan.matchedRules,
            error: fileScan.reason,
            ...makeErrorInfo('BLOCKED_SENSITIVE_DATA'),
            timestamp: nowIso(),
          },
          true,
        );
      }

      const images = await loadLocalImages(params.image_paths, 20);

      const res = (await bridge.callTool('fb_post_marketplace', {
        target_url: targetUrl,
        title: params.title,
        price: params.price,
        description: params.description,
        category: params.category,
        condition: params.condition,
        location: params.location,
        images,
        auto_submit: params.auto_submit,
      })) as Record<string, unknown>;

      const status =
        (res.status as 'published' | 'draft_ready' | 'needs_review' | 'checkpoint' | 'error') ||
        'error';
      const isErr = status === 'error' || status === 'checkpoint';
      const errFields =
        isErr || status === 'needs_review'
          ? makeErrorInfo(
              parseExtensionErrorCode(
                res.error_code,
                status === 'checkpoint'
                  ? 'FB_CHECKPOINT_OR_RESTRICTED'
                  : status === 'needs_review'
                    ? 'MARKETPLACE_FIELDS_INCOMPLETE'
                    : 'UNKNOWN_ERROR',
              ),
            )
          : {};

      return jsonResult(
        {
          status,
          target_url: String(res.target_url || targetUrl),
          fields_filled:
            (res.fields_filled as Record<string, 'filled' | 'needs_manual' | 'skipped'>) || {},
          images_attached: Number(res.images_attached ?? images.length),
          ...(res.warning ? { warning: String(res.warning) } : {}),
          ...(res.error ? { error: String(res.error) } : {}),
          ...errFields,
          timestamp: nowIso(),
        },
        isErr,
      );
    } catch (err) {
      const classified = classifyThrownError(err);
      return jsonResult(
        {
          status: 'error',
          target_url: targetUrl,
          fields_filled: {},
          images_attached: 0,
          ...classified,
          timestamp: nowIso(),
        },
        true,
      );
    }
  },
};

export const facebookTools: ToolDefinition[] = [
  fbCheckSessionTool,
  fbPostProfileTool,
  fbPostGroupTool,
  fbPostGroupsBatchTool,
  fbPostMarketplaceTool,
];
