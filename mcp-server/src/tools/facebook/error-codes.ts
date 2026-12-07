import { z } from 'zod';

export const fbErrorCodeSchema = z
  .enum([
    'EXTENSION_DISCONNECTED',
    'FB_NOT_LOGGED_IN',
    'FB_CHECKPOINT_OR_RESTRICTED',
    'BLOCKED_SENSITIVE_DATA',
    'INVALID_INPUT_SCHEMA',
    'IMAGE_FILE_NOT_FOUND',
    'IMAGE_INVALID_FORMAT',
    'COMPOSER_NOT_FOUND',
    'EDITOR_NOT_OPENED',
    'IMAGE_UPLOAD_INPUT_NOT_FOUND',
    'SUBMIT_BUTTON_DISABLED_OR_MISSING',
    'SUBMIT_DIALOG_STUCK',
    'MARKETPLACE_FIELDS_INCOMPLETE',
    'BRIDGE_TIMEOUT',
    'UNKNOWN_ERROR',
  ])
  .describe(
    'Standardized machine-readable error code so the AI agent knows the exact failure cause and whether to retry, fix input, or stop and alert the user.',
  );

export type FbErrorCode = z.infer<typeof fbErrorCodeSchema>;

export interface StandardizedErrorInfo {
  error_code: FbErrorCode;
  retryable: boolean;
  recommended_action: string;
}

export const ERROR_CATALOG: Record<FbErrorCode, { retryable: boolean; recommended_action: string }> = {
  EXTENSION_DISCONNECTED: {
    retryable: true,
    recommended_action:
      'Ask the user to open Chrome and verify the FB Poster MCP extension is enabled (green ON badge), then retry.',
  },
  FB_NOT_LOGGED_IN: {
    retryable: false,
    recommended_action:
      'Stop posting. Ask the user to log into Facebook manually in their Chrome browser, then call fb_check_session again.',
  },
  FB_CHECKPOINT_OR_RESTRICTED: {
    retryable: false,
    recommended_action:
      'HALT all Facebook posting immediately. Notify the user to inspect their Facebook account for security checkpoint or rate-limit warnings.',
  },
  BLOCKED_SENSITIVE_DATA: {
    retryable: false,
    recommended_action:
      'Do NOT retry with the same text/files. Remove all API keys, tokens, cookies, passwords, or account credentials before calling the tool again.',
  },
  INVALID_INPUT_SCHEMA: {
    retryable: false,
    recommended_action:
      'Fix the invalid input parameter (e.g. group_url format, required title/price/image_paths) according to the tool schema before retrying.',
  },
  IMAGE_FILE_NOT_FOUND: {
    retryable: false,
    recommended_action:
      'Verify the local file path exists on disk or ask the user to re-send the image before retrying.',
  },
  IMAGE_INVALID_FORMAT: {
    retryable: false,
    recommended_action:
      'Only valid .jpg/.jpeg/.png/.webp/.gif images under 15MB are accepted. Convert or replace the file before retrying.',
  },
  COMPOSER_NOT_FOUND: {
    retryable: false,
    recommended_action:
      'Check that the user has joined this group and has posting permissions (or that Facebook is logged in on this tab).',
  },
  EDITOR_NOT_OPENED: {
    retryable: true,
    recommended_action:
      'Facebook composer dialog failed to open. Retry once; if it fails again, ask the user to check the Chrome tab.',
  },
  IMAGE_UPLOAD_INPUT_NOT_FOUND: {
    retryable: false,
    recommended_action:
      'Could not find the image uploader inside Facebook composer. Ask the user to check the tab or post text-only.',
  },
  SUBMIT_BUTTON_DISABLED_OR_MISSING: {
    retryable: false,
    recommended_action:
      'Post/Publish button stayed disabled (missing required field, slow image upload, or group rule restriction). Ask the user to review the open Chrome tab.',
  },
  SUBMIT_DIALOG_STUCK: {
    retryable: false,
    recommended_action:
      'Do NOT auto-retry (risk of duplicate post). Ask the user to check the open Chrome tab to see if the post published or needs manual confirmation.',
  },
  MARKETPLACE_FIELDS_INCOMPLETE: {
    retryable: false,
    recommended_action:
      'Some Marketplace fields (such as Category or Condition) need manual selection in the open Chrome tab before clicking Publish.',
  },
  BRIDGE_TIMEOUT: {
    retryable: false,
    recommended_action:
      'Timed out waiting for Chrome. Do NOT auto-retry a post blindly — ask the user to check the Chrome tab first to avoid duplicate posts.',
  },
  UNKNOWN_ERROR: {
    retryable: false,
    recommended_action:
      'Report the error message to the user and ask them to inspect the Chrome tab before retrying.',
  },
};

export function makeErrorInfo(code: FbErrorCode): StandardizedErrorInfo {
  const meta = ERROR_CATALOG[code] || ERROR_CATALOG.UNKNOWN_ERROR;
  return {
    error_code: code,
    retryable: meta.retryable,
    recommended_action: meta.recommended_action,
  };
}

/**
 * Classify an exception thrown by Zod, image-loader, or ExtensionBridge into a valid FbErrorCode.
 */
export function classifyThrownError(err: unknown): StandardizedErrorInfo & { error: string } {
  if (err instanceof z.ZodError) {
    const details = err.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
    return {
      ...makeErrorInfo('INVALID_INPUT_SCHEMA'),
      error: `Invalid parameters: ${details}`,
    };
  }

  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (lower.includes('extension not connected') || lower.includes('extension disconnected')) {
    return { ...makeErrorInfo('EXTENSION_DISCONNECTED'), error: msg };
  }
  if (lower.includes('timed out')) {
    return { ...makeErrorInfo('BRIDGE_TIMEOUT'), error: msg };
  }
  if (lower.includes('image file not found') || lower.includes('path is not a file')) {
    return { ...makeErrorInfo('IMAGE_FILE_NOT_FOUND'), error: msg };
  }
  if (
    lower.includes('unsupported image extension') ||
    lower.includes('magic-byte') ||
    lower.includes('exceeds 15mb') ||
    lower.includes('image file is empty') ||
    lower.includes('too many images')
  ) {
    return { ...makeErrorInfo('IMAGE_INVALID_FORMAT'), error: msg };
  }

  return { ...makeErrorInfo('UNKNOWN_ERROR'), error: msg };
}

/**
 * Safely parse an error_code returned from the Chrome extension.
 */
export function parseExtensionErrorCode(raw: unknown, fallback: FbErrorCode = 'UNKNOWN_ERROR'): FbErrorCode {
  const parsed = fbErrorCodeSchema.safeParse(raw);
  return parsed.success ? parsed.data : fallback;
}
