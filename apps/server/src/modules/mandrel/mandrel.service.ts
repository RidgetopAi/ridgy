import type { ServerConfig } from '../../config/env.js';

interface McpRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: {
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
  };
  error?: {
    code?: number;
    message?: string;
  };
}

export class MandrelBridgeError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 502
  ) {
    super(message);
    this.name = 'MandrelBridgeError';
  }
}

/**
 * Lightweight Streamable HTTP MCP JSON-RPC 2.0 client for Brian's Mandrel instance
 * (e.g. https://brian.mandrel.ridgetopai.net/mcp).
 */
export class MandrelBridgeService {
  public readonly isConfigured: boolean;
  public readonly url: string | null;
  private reqCounter = 1;

  constructor(private readonly config: ServerConfig) {
    this.isConfigured = Boolean(config.mandrelUrl && config.mandrelApiKey);
    this.url = config.mandrelUrl || null;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    if (!this.isConfigured || !this.url) {
      throw new MandrelBridgeError(
        'Mandrel Bridge is not configured. Set MANDREL_URL and MANDREL_API_KEY in .env.',
        503
      );
    }

    const id = this.reqCounter++;
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${this.config.mandrelApiKey}`,
        'X-Actor-ID': this.config.mandrelActorId || 'ridgy',
        'X-Connection-ID': 'ridgy-assistant',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: {
          name,
          arguments: args,
        },
      }),
    });

    const rawText = await res.text();
    if (!res.ok) {
      throw new MandrelBridgeError(
        `Mandrel HTTP ${res.status}: ${rawText.slice(0, 240)}`,
        res.status >= 500 ? 502 : res.status
      );
    }

    const rpc = this.parseRpcResponse(rawText);
    if (rpc.error) {
      throw new MandrelBridgeError(rpc.error.message || 'Mandrel RPC error', 502);
    }

    const textParts = (rpc.result?.content ?? [])
      .map((c) => c.text ?? '')
      .filter(Boolean);
    const output = textParts.join('\n').trim();

    if (rpc.result?.isError) {
      throw new MandrelBridgeError(output || 'Mandrel tool returned an error', 400);
    }

    return output || 'OK';
  }

  private parseRpcResponse(rawText: string): McpRpcResponse {
    const trimmed = rawText.trim();
    if (trimmed.startsWith('{')) {
      return JSON.parse(trimmed) as McpRpcResponse;
    }
    // Parse SSE response frames (`data: {...}`)
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);

    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        return JSON.parse(dataLines[i]) as McpRpcResponse;
      } catch {
        // continue
      }
    }
    throw new MandrelBridgeError(`Unexpected Mandrel response: ${trimmed.slice(0, 180)}`);
  }

  async ping(): Promise<string> {
    return this.callTool('discover', { action: 'ping' });
  }

  async listProjects(): Promise<string> {
    return this.callTool('project', { action: 'list' });
  }

  async getBriefing(projectName?: string): Promise<string> {
    if (projectName?.trim()) {
      await this.callTool('project', { action: 'switch', project: projectName.trim() });
    }
    return this.callTool('project', { action: 'briefing' });
  }

  async search(query: string, projectName?: string): Promise<string> {
    if (projectName?.trim()) {
      await this.callTool('project', { action: 'switch', project: projectName.trim() });
    }
    return this.callTool('smart_search', { query });
  }

  async storeContext(input: {
    content: string;
    type?: string;
    tags?: string[];
    project?: string;
  }): Promise<string> {
    if (input.project?.trim()) {
      await this.callTool('project', { action: 'switch', project: input.project.trim() });
    }
    return this.callTool('context', {
      action: 'store',
      content: input.content,
      type: input.type || 'note',
      ...(input.tags && input.tags.length > 0 ? { tags: input.tags } : {}),
    });
  }
}
