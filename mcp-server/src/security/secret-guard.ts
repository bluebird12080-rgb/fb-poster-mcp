/**
 * Secret Guard (DLP) — Blocks sensitive credentials, API keys, tokens, cookies,
 * and account/password pairs from ever leaving the machine via Facebook posting tools.
 *
 * IMPORTANT: Never echo the matched secret value back in error messages or logs.
 */

export interface SecretScanResult {
  safe: boolean;
  matchedRules: string[];
  reason?: string;
}

interface SecretRule {
  id: string;
  description: string;
  pattern: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  // Provider API Keys & Tokens
  {
    id: 'openai_api_key',
    description: 'OpenAI API key (sk-...)',
    pattern: /\bsk-(?:proj-|svcacct-|live-|test-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: 'anthropic_api_key',
    description: 'Anthropic API key (sk-ant-...)',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: 'google_api_key',
    description: 'Google / Gemini API key (AIza...)',
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/,
  },
  {
    id: 'github_token',
    description: 'GitHub token (ghp_/gho_/ghu_/ghs_/github_pat_)',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  },
  {
    id: 'aws_access_key',
    description: 'AWS Access Key ID (AKIA/ASIA...)',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    id: 'slack_token',
    description: 'Slack token (xox...)',
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{15,}\b/,
  },
  {
    id: 'stripe_key',
    description: 'Stripe secret/restricted key',
    pattern: /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/,
  },
  {
    id: 'telegram_bot_token',
    description: 'Telegram bot token',
    pattern: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/,
  },
  {
    id: 'jwt_token',
    description: 'JWT token (eyJ...)',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
  {
    id: 'bearer_token',
    description: 'HTTP Bearer authorization token',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
  },
  {
    id: 'private_key_block',
    description: 'PEM private key block',
    pattern: /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+|DSA\s+|PGP\s+)?PRIVATE\s+KEY-----/i,
  },
  {
    id: 'database_connection_url',
    description: 'Database connection string with credentials',
    pattern: /\b(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|amqp):\/\/[^:\s/]+:[^@\s/]+@/i,
  },
  {
    id: 'facebook_session_cookie',
    description: 'Facebook session cookie (c_user / xs / datr)',
    pattern: /\b(?:c_user\s*=\s*\d{6,}|xs\s*=\s*[0-9A-Za-z%_-]{15,}|fr\s*=\s*[0-9A-Za-z._-]{20,})\b/i,
  },
  // Explicit key-value secret assignments (English)
  {
    id: 'env_secret_assignment',
    description: 'Explicit API key / secret / token assignment',
    pattern:
      /\b(?:api[_-]?key|api[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|bot[_-]?token|webhook[_-]?secret)\s*[:=]\s*["']?[^\s"']{6,}/i,
  },
  {
    id: 'password_assignment_en',
    description: 'Explicit password / credential assignment',
    pattern: /\b(?:password|passwd|pwd|passcode)\s*[:=]\s*["']?[^\s"']{3,}/i,
  },
  // Explicit key-value credential assignments (Vietnamese: tk, mk, tài khoản, mật khẩu)
  {
    id: 'credential_assignment_vi',
    description: 'Vietnamese account/password pattern (tk/mk/tài khoản/mật khẩu)',
    pattern:
      /(?:^|[\s,;|/(\[])(?:mật\s*khẩu|mat\s*khau|mk|pass|tài\s*khoản|tai\s*khoan|tk)\s*[:=\-]\s*[^\s,;|)\]]{3,}/iu,
  },
  {
    id: 'account_password_pair',
    description: 'Account + password pair on same message',
    pattern:
      /(?:tài\s*khoản|tai\s*khoan|\btk\b|username|email\s*login)[\s\S]{0,80}(?:mật\s*khẩu|mat\s*khau|\bmk\b|password|passwd|\bpass\b)\s*[:=\-\s]\s*\S{3,}/iu,
  },
];

const SENSITIVE_FILENAME_PATTERNS: RegExp[] = [
  /\.env(?:\.|$)/i,
  /\.(?:pem|key|p12|pfx|crt|cer|jks|kdbx|sqlite|db|json|yaml|yml|toml|ini|txt|csv|log|sh|ps1|bat)$/i,
  /(?:secret|credential|password|token|cookie|id_rsa|id_ed25519)/i,
];

/**
 * Scan one or more text fields for sensitive information before publishing.
 */
export function scanOutboundText(fields: Record<string, string | undefined>): SecretScanResult {
  const matched = new Set<string>();

  for (const [fieldName, rawValue] of Object.entries(fields)) {
    if (!rawValue || typeof rawValue !== 'string') continue;
    for (const rule of SECRET_RULES) {
      if (rule.pattern.test(rawValue)) {
        matched.add(`${fieldName}:${rule.id}`);
      }
    }
  }

  if (matched.size > 0) {
    const matchedRules = Array.from(matched);
    return {
      safe: false,
      matchedRules,
      reason:
        'Blocked outbound Facebook post: sensitive data detected (API key, token, cookie, or account/password). ' +
        'Remove all credentials and secrets before posting.',
    };
  }

  return { safe: true, matchedRules: [] };
}

/**
 * Validate that local file paths intended for upload do not look like secret/config files.
 */
export function scanOutboundFilePaths(filePaths: string[] | undefined): SecretScanResult {
  if (!filePaths || filePaths.length === 0) {
    return { safe: true, matchedRules: [] };
  }

  const matched: string[] = [];
  for (const p of filePaths) {
    const base = p.split(/[\\/]/).pop() || p;
    for (const pattern of SENSITIVE_FILENAME_PATTERNS) {
      if (pattern.test(base)) {
        matched.push(`file:${base}`);
        break;
      }
    }
  }

  if (matched.length > 0) {
    return {
      safe: false,
      matchedRules: matched,
      reason:
        'Blocked file upload: one or more paths appear to be non-image or sensitive files. ' +
        'Only standard image files (.jpg, .jpeg, .png, .webp, .gif) are allowed.',
    };
  }

  return { safe: true, matchedRules: [] };
}
