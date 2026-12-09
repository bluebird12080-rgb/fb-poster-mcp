import { describe, it, expect, vi } from 'vitest';
import { writeFile, unlink } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { scanOutboundText, scanOutboundFilePaths } from '../mcp-server/src/security/secret-guard.js';
import { loadLocalImages } from '../mcp-server/src/utils/image-loader.js';
import {
  fbPostProfileTool,
  fbPostGroupTool,
  fbPostGroupsBatchTool,
  fbPostMarketplaceTool,
} from '../mcp-server/src/tools/facebook/index.js';
import type { ExtensionBridge } from '../mcp-server/src/bridge.js';

describe('Secret Guard (DLP)', () => {
  it('allows normal Vietnamese and English Facebook sales posts', () => {
    const res = scanOutboundText({
      title: 'iPhone 15 Pro Max 256GB VN/A fullbox',
      content: 'Pass lại máy đẹp keng 99%, pin 98%, giá 24.5 triệu. Liên hệ inbox hoặc gọi 0912345678.',
      description: 'Hàng chính hãng, bao test 7 ngày tại Hà Nội.',
    });
    expect(res.safe).toBe(true);
    expect(res.matchedRules).toEqual([]);
  });

  it('blocks API keys, tokens, cookies, and private keys', () => {
    const cases = [
      'Here is my OpenAI key: sk-proj-1234567890abcdefghijklmnop',
      'Gemini key AIzaSyD-9x8y7z6w5v4u3t2s1r0q9p8o7n6m5',
      'GitHub token ghp_1234567890abcdefghijklmnopqrstuv',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'Cookie: c_user=10001234567890; xs=42%3Aabcdef1234567890%3A2',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0',
    ];
    for (const content of cases) {
      const res = scanOutboundText({ content });
      expect(res.safe, `Expected blocked for: ${content.slice(0, 30)}`).toBe(false);
    }
  });

  it('blocks Vietnamese account/password pairs (tk, mk, tài khoản, mật khẩu)', () => {
    const cases = [
      'tk: admin@gmail.com | mk: matkhau123',
      'Tài khoản: user01, mật khẩu: secret999',
      'password=supersecret123',
      'api_key=my_super_secret_value_123',
    ];
    for (const content of cases) {
      const res = scanOutboundText({ content });
      expect(res.safe, `Expected blocked for: ${content}`).toBe(false);
    }
  });

  it('blocks sensitive or non-image file paths', () => {
    const res = scanOutboundFilePaths(['C:\\project\\.env', 'C:\\keys\\id_rsa.pem']);
    expect(res.safe).toBe(false);
    expect(res.matchedRules.length).toBe(2);
  });
});

describe('Local Image Loader', () => {
  it('rejects a fake .jpg file whose bytes are plain text (.env disguised as .jpg)', async () => {
    const fakePath = join(tmpdir(), `fake-${Date.now()}.jpg`);
    await writeFile(fakePath, 'API_KEY=secret1234567890');
    try {
      await expect(loadLocalImages([fakePath])).rejects.toThrow(/magic-byte/i);
    } finally {
      await unlink(fakePath);
    }
  });

  it('accepts a valid PNG image with real PNG magic bytes', async () => {
    const pngPath = join(tmpdir(), `valid-${Date.now()}.png`);
    // Minimal valid 12+ byte PNG header
    const pngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    await writeFile(pngPath, pngHeader);
    try {
      const loaded = await loadLocalImages([pngPath]);
      expect(loaded).toHaveLength(1);
      expect(loaded[0].mimeType).toBe('image/png');
    } finally {
      await unlink(pngPath);
    }
  });
});

describe('Facebook MCP Tools Guardrails', () => {
  const mockBridge = {
    isConnected: () => true,
    waitForConnection: vi.fn(),
    callTool: vi.fn(),
  } as unknown as ExtensionBridge;

  it('forwards multiline caption with line breaks verbatim in fb_post_profile', async () => {
    const captureBridge = {
      isConnected: () => true,
      waitForConnection: vi.fn(),
      callTool: vi.fn().mockResolvedValue({
        status: 'draft_ready',
        target_url: 'https://www.facebook.com/me',
        images_attached: 0,
      }),
    } as unknown as ExtensionBridge;

    const caption = 'gtx 660 2gd5 - 660k/1\nbảo hành 30 ngày lỗi đổi';
    const result = await fbPostProfileTool.handler(captureBridge, {
      content: caption,
    });

    expect(result.isError).toBeFalsy();
    expect(captureBridge.callTool).toHaveBeenCalledWith(
      'fb_post_profile',
      expect.objectContaining({
        content: caption,
      }),
    );
  });

  it('blocks fb_post_profile BEFORE calling Chrome bridge when text contains secret', async () => {
    const result = await fbPostProfileTool.handler(mockBridge, {
      content: 'Bán hàng test tk: admin@test.com mk: 12345678',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.status).toBe('blocked_sensitive_data');
    expect(result.structuredContent?.error_code).toBe('BLOCKED_SENSITIVE_DATA');
    expect(result.structuredContent?.retryable).toBe(false);
    expect(result.structuredContent?.recommended_action).toBeTruthy();
    expect(mockBridge.callTool).not.toHaveBeenCalled();
  });

  it('returns INVALID_INPUT_SCHEMA for invalid non-group URL in fb_post_group', async () => {
    const result = await fbPostGroupTool.handler(mockBridge, {
      group_url: 'https://example.com/not-a-group',
      content: 'Hello',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.status).toBe('error');
    expect(result.structuredContent?.error_code).toBe('INVALID_INPUT_SCHEMA');
    expect(result.structuredContent?.retryable).toBe(false);
  });

  it('returns IMAGE_FILE_NOT_FOUND when image path does not exist', async () => {
    const result = await fbPostProfileTool.handler(mockBridge, {
      content: 'Bán RTX 3070 đẹp keng',
      image_paths: ['C:\\does-not-exist-12345\\card.jpg'],
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error_code).toBe('IMAGE_FILE_NOT_FOUND');
    expect(result.structuredContent?.retryable).toBe(false);
  });

  it('returns BRIDGE_TIMEOUT when extension call times out', async () => {
    const timeoutBridge = {
      isConnected: () => true,
      waitForConnection: vi.fn(),
      callTool: vi.fn().mockRejectedValue(new Error('Tool call timed out after 1 attempts: fb_post_profile')),
    } as unknown as ExtensionBridge;

    const result = await fbPostProfileTool.handler(timeoutBridge, {
      content: 'Bán RTX 3070 đẹp keng',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.error_code).toBe('BRIDGE_TIMEOUT');
    expect(result.structuredContent?.retryable).toBe(false);
  });

  it('blocks fb_post_groups_batch BEFORE touching browser if secret detected', async () => {
    const result = await fbPostGroupsBatchTool.handler(mockBridge, {
      group_urls: ['https://www.facebook.com/groups/123456789'],
      content: 'API_KEY=super_secret_token_value',
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.status).toBe('blocked_sensitive_data');
    expect(result.structuredContent?.error_code).toBe('BLOCKED_SENSITIVE_DATA');
    expect(mockBridge.callTool).not.toHaveBeenCalled();
  });

  it('blocks fb_post_marketplace BEFORE touching browser if description contains password', async () => {
    const result = await fbPostMarketplaceTool.handler(mockBridge, {
      title: 'Bán laptop cũ',
      price: 12000000,
      description: 'Máy đẹp, mật khẩu: mypassword123',
      image_paths: ['C:\\fake\\photo.jpg'],
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent?.status).toBe('blocked_sensitive_data');
    expect(result.structuredContent?.error_code).toBe('BLOCKED_SENSITIVE_DATA');
    expect(mockBridge.callTool).not.toHaveBeenCalled();
  });
});
