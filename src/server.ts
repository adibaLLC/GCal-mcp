import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

// Import tool registry
import { ToolRegistry } from './tools/registry.js';
import { HttpTransportHandler, HttpTransportConfig } from './transports/http.js';
import { ServerConfig } from './config/TransportConfig.js';
import { BaserowProfile, resolveBaserowProfile } from './context.js';

const __server_dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_VERSION = JSON.parse(readFileSync(join(__server_dirname, '..', 'package.json'), 'utf-8')).version;

export class GoogleCalendarMcpServer {
  private server: McpServer;
  private config: ServerConfig;

  constructor(config: ServerConfig) {
    this.config = config;
    this.server = this.createMcpServer();
  }

  public createMcpServer(profileName?: string): McpServer {
    const profile = resolveBaserowProfile(profileName);
    const server = new McpServer({
      name: "google-calendar",
      version: SERVER_VERSION
    });
    ToolRegistry.registerAll(
      server,
      (handler: any, args: any) => this.executeWithHandler(handler, args, profile),
      this.config
    );
    this.sanitizeToolSchemas(server);
    return server;
  }

  async initialize(): Promise<void> {
    this.validateEnvironment();
    this.setupGracefulShutdown();
  }

  private validateEnvironment(): void {
    const requiredVars = [
      'BASEROW_URL',
      'BASEROW_DATABASE_TOKEN',
      'BASEROW_TABLE_ID',
      'MASTER_ENCRYPTION_KEY',
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET'
    ];
    const missingVars = requiredVars.filter(varName => !process.env[varName]);
    if (missingVars.length > 0) {
      throw new Error(`Missing required environment variables: ${missingVars.join(', ')}`);
    }
  }

  private sanitizeToolSchemas(mcpServer: McpServer): void {
    // ponytail: monkey-patch tools/list handler to strip additionalProperties (Gemini compat).
    // Add cleaner SDK hook when available.
    const serverAny = (mcpServer as any).server;
    const originalHandler = serverAny._requestHandlers.get('tools/list');
    
    if (originalHandler) {
      serverAny._requestHandlers.set('tools/list', async (request: any, extra: any) => {
        const response = await originalHandler(request, extra);
        
        const removeUnsupportedKeys = (obj: any) => {
          if (Array.isArray(obj)) {
            obj.forEach(removeUnsupportedKeys);
          } else if (obj !== null && typeof obj === 'object') {
            delete obj.additionalProperties;
            delete obj.$schema;
            for (const key in obj) removeUnsupportedKeys(obj[key]);
          }
        };

        if (response?.tools) {
          response.tools.forEach((tool: any) => removeUnsupportedKeys(tool.inputSchema));
        }
        
        return response;
      });
    }
  }

  private async executeWithHandler(handler: any, args: any, profile?: BaserowProfile): Promise<{ content: Array<{ type: "text"; text: string }> }> {
    if (!args || typeof args.dentist_id !== 'string') {
      throw new Error("Missing required parameter: dentist_id");
    }

    const { authContext } = await import('./context.js');
    const activeProfile = profile ?? resolveBaserowProfile('dent');

    return await authContext.run({ rowId: args.dentist_id, timezone: 'UTC', profile: activeProfile }, async () => {
      return await handler.runTool(args);
    });
  }

  async start(): Promise<void> {
    const httpConfig: HttpTransportConfig = {
      port: process.env.PORT ? parseInt(process.env.PORT, 10) : 3000,
      host: '0.0.0.0'
    };
    const httpHandler = new HttpTransportHandler((profile) => this.createMcpServer(profile), httpConfig);
    await httpHandler.connect();
  }

  private setupGracefulShutdown(): void {
    const cleanup = async () => {
      try {
        this.server.close();
        process.exit(0);
      } catch (error: unknown) {
        process.stderr.write(`Error during cleanup: ${error instanceof Error ? error.message : error}\n`);
        process.exit(1);
      }
    };

    process.on("SIGINT", cleanup);
    process.on("SIGTERM", cleanup);
  }

  // Expose server for testing
  getServer(): McpServer {
    return this.server;
  }
}
