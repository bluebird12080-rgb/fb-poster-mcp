#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ExtensionBridge } from './bridge.js';
import { facebookTools } from './tools/facebook/index.js';
import { classifyThrownError } from './tools/facebook/error-codes.js';
import { allTools as rawBrowserTools } from './tools/index.js';
import type { ToolDefinition } from './tools/types.js';
import { jsonResult } from './tools/types.js';

const WS_PORT = parseInt(process.env.WS_PORT || '7225', 10);
const ENABLE_RAW_BROWSER_TOOLS = process.env.ENABLE_RAW_BROWSER_TOOLS === 'true';
const SERVER_NAME = 'fb-poster-mcp';
const SERVER_VERSION = '1.0.0';

const bridge = new ExtensionBridge({ port: WS_PORT });

const server = new McpServer({
  name: SERVER_NAME,
  version: SERVER_VERSION,
});

const registeredTools: ToolDefinition[] = ENABLE_RAW_BROWSER_TOOLS
  ? [...facebookTools, ...rawBrowserTools]
  : [...facebookTools];

for (const tool of registeredTools) {
  server.registerTool(
    tool.name,
    {
      description: tool.description,
      inputSchema: tool.inputSchema.shape,
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema.shape } : {}),
    },
    async (params: Record<string, unknown>) => {
      try {
        return await tool.handler(bridge, params);
      } catch (err) {
        const classified = classifyThrownError(err);
        return jsonResult(
          {
            status: 'error',
            ...classified,
            timestamp: new Date().toISOString(),
          },
          true,
        );
      }
    },
  );
}

async function main(): Promise<void> {
  await bridge.start();
  console.error(`[${SERVER_NAME}] WebSocket listening on ws://localhost:${WS_PORT}`);
  console.error(
    `[${SERVER_NAME}] Registered ${registeredTools.length} tools (raw browser tools: ${ENABLE_RAW_BROWSER_TOOLS ? 'ON' : 'OFF'})`,
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[${SERVER_NAME}] MCP server connected via stdio`);
}

main().catch((err) => {
  console.error(`[${SERVER_NAME}] Fatal:`, err);
  process.exit(1);
});
