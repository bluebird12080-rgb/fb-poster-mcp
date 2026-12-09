import { z } from 'zod';
import { fbErrorCodeSchema } from './error-codes.js';

const FB_GROUP_URL_REGEX = /^https:\/\/(?:www\.|m\.|web\.)?facebook\.com\/groups\/[^/?#\s]+/i;

export const fbGroupUrlSchema = z
  .string()
  .trim()
  .regex(
    FB_GROUP_URL_REGEX,
    'Must be a valid Facebook Group URL starting with https://www.facebook.com/groups/<group-id-or-slug>',
  )
  .describe('Direct Facebook Group URL (e.g. "https://www.facebook.com/groups/123456789")');

export const imagePathsSchema = z
  .array(z.string().min(1))
  .max(10)
  .optional()
  .describe(
    'Optional list of local image file paths on this machine (.jpg, .jpeg, .png, .webp, .gif; max 10 files, 15MB each). ' +
      'The MCP server validates magic bytes and attaches them via the Chrome extension.',
  );

const standardErrorFields = {
  error_code: fbErrorCodeSchema.optional(),
  retryable: z.boolean().optional().describe('Whether the agent may safely retry this call automatically.'),
  recommended_action: z
    .string()
    .optional()
    .describe('Actionable next step for the AI agent when an error or warning occurs.'),
};

// --- 1. fb_check_session ---

export const fbCheckSessionInputSchema = z.object({
  open_if_missing: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      'If true (default), opens https://www.facebook.com in a tab when no Facebook tab is currently open to verify login status.',
    ),
});

export const fbCheckSessionOutputSchema = z.object({
  status: z.enum(['logged_in', 'logged_out', 'checkpoint', 'extension_disconnected']),
  account_name: z.string().optional(),
  current_url: z.string().optional(),
  warning: z.string().optional(),
  error: z.string().optional(),
  ...standardErrorFields,
  checked_at: z.string(),
});

// --- 2. fb_post_profile ---

export const fbPostProfileInputSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Post content cannot be empty')
    .max(60000)
    .describe(
      'Exact text body of the Facebook post. Preserve the user\'s original wording and line breaks (\\n) verbatim. Must NEVER contain API keys, tokens, cookies, passwords, or account credentials (automatically blocked by Secret Guard).',
    ),
  image_paths: imagePathsSchema,
  auto_submit: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'If false (default, safest), fills the post text and attaches images in the real Chrome tab and stops so the user can review and click Post. ' +
        'Set to true only when the user explicitly requests automatic publishing.',
    ),
});

export const fbPostProfileOutputSchema = z.object({
  status: z.enum(['published', 'draft_ready', 'blocked_sensitive_data', 'checkpoint', 'error']),
  target_url: z.string(),
  images_attached: z.number().int().min(0),
  matched_rules: z.array(z.string()).optional(),
  warning: z.string().optional(),
  error: z.string().optional(),
  ...standardErrorFields,
  timestamp: z.string(),
});

// --- 3. fb_post_group ---

export const fbPostGroupInputSchema = z.object({
  group_url: fbGroupUrlSchema,
  content: z
    .string()
    .trim()
    .min(1, 'Post content cannot be empty')
    .max(60000)
    .describe(
      'Exact text body to publish in the group. Preserve the user\'s original wording and line breaks (\\n) verbatim. Must NEVER contain API keys, tokens, cookies, passwords, or account credentials.',
    ),
  image_paths: imagePathsSchema,
  first_comment: z
    .string()
    .trim()
    .max(8000)
    .optional()
    .describe(
      'Optional first comment to post immediately after the group post is published (only when auto_submit is true).',
    ),
  auto_submit: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'If false (default), opens the group composer, fills text and images, and leaves it ready for human review. ' +
        'Set to true to click Post automatically.',
    ),
});

export const fbPostGroupOutputSchema = z.object({
  status: z.enum([
    'published',
    'pending_approval',
    'draft_ready',
    'blocked_sensitive_data',
    'checkpoint',
    'error',
  ]),
  group_url: z.string(),
  images_attached: z.number().int().min(0),
  first_comment_posted: z.boolean().optional(),
  matched_rules: z.array(z.string()).optional(),
  warning: z.string().optional(),
  error: z.string().optional(),
  ...standardErrorFields,
  timestamp: z.string(),
});

// --- 4. fb_post_groups_batch ---

export const fbPostGroupsBatchInputSchema = z.object({
  group_urls: z
    .array(fbGroupUrlSchema)
    .min(1)
    .max(20)
    .describe('List of Facebook Group URLs (1 to 20 groups) to post sequentially.'),
  content: z
    .string()
    .trim()
    .min(1, 'Post content cannot be empty')
    .max(60000)
    .describe(
      'Exact text body to publish across the groups. Preserve the user\'s original wording and line breaks (\\n) verbatim. Must NEVER contain API keys, tokens, cookies, passwords, or account credentials.',
    ),
  image_paths: imagePathsSchema,
  delay_min_sec: z
    .number()
    .int()
    .min(15)
    .max(600)
    .optional()
    .default(45)
    .describe('Minimum randomized anti-ban delay in seconds between consecutive groups (default: 45, min: 15).'),
  delay_max_sec: z
    .number()
    .int()
    .min(20)
    .max(900)
    .optional()
    .default(90)
    .describe('Maximum randomized anti-ban delay in seconds between consecutive groups (default: 90).'),
  auto_submit: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'If false (default), stops in draft mode. For batch posting across multiple groups, set auto_submit: true after verifying with a single group.',
    ),
});

export const fbPostGroupsBatchOutputSchema = z.object({
  status: z.enum(['completed', 'partial_halted_checkpoint', 'blocked_sensitive_data', 'error']),
  total: z.number().int().min(0),
  succeeded: z.number().int().min(0),
  failed: z.number().int().min(0),
  halted_early: z.boolean(),
  matched_rules: z.array(z.string()).optional(),
  error: z.string().optional(),
  ...standardErrorFields,
  results: z.array(fbPostGroupOutputSchema),
  timestamp: z.string(),
});

// --- 5. fb_post_marketplace ---

export const fbMarketplaceConditionSchema = z.enum([
  'new',
  'used_like_new',
  'used_good',
  'used_fair',
]);

export const fbPostMarketplaceInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2)
    .max(150)
    .describe('Listing title (e.g. "iPhone 15 Pro Max 256GB VN/A"). Must not contain sensitive credentials.'),
  price: z
    .number()
    .min(0)
    .describe('Numeric listing price (e.g. 25000000 for 25,000,000 VND, or 0 for Free).'),
  description: z
    .string()
    .trim()
    .min(1)
    .max(10000)
    .describe('Detailed item description. Must NEVER contain API keys, tokens, passwords, or account credentials.'),
  category: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe(
      'Optional Facebook Marketplace category name (English or Vietnamese, e.g. "Electronics", "Đồ điện tử", "Furniture").',
    ),
  condition: fbMarketplaceConditionSchema
    .optional()
    .default('used_like_new')
    .describe('Item condition: "new", "used_like_new", "used_good", or "used_fair".'),
  location: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe('Optional city/area location (leave omitted to keep your default Facebook Marketplace location).'),
  image_paths: z
    .array(z.string().min(1))
    .min(1, 'Marketplace listings require at least 1 product image')
    .max(20)
    .describe('List of 1 to 20 local product image file paths (.jpg, .jpeg, .png, .webp, .gif; max 15MB each).'),
  auto_submit: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'If false (default, recommended), fills title, price, category, condition, description, and uploads photos on https://www.facebook.com/marketplace/create/item for user review. ' +
        'Set to true to automatically click Next -> Publish.',
    ),
});

export const fbPostMarketplaceOutputSchema = z.object({
  status: z.enum([
    'published',
    'draft_ready',
    'needs_review',
    'blocked_sensitive_data',
    'checkpoint',
    'error',
  ]),
  target_url: z.string(),
  fields_filled: z.record(z.string(), z.enum(['filled', 'needs_manual', 'skipped'])),
  images_attached: z.number().int().min(0),
  matched_rules: z.array(z.string()).optional(),
  warning: z.string().optional(),
  error: z.string().optional(),
  ...standardErrorFields,
  timestamp: z.string(),
});
