import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import http from "http";
import pino from "pino";

const logger = pino();

export interface HttpTransportConfig {
  port?: number;
  host?: string;
}

export class HttpTransportHandler {
  private createServer: (profile?: string) => McpServer;
  private config: HttpTransportConfig;

  constructor(createServer: (profile?: string) => McpServer, config: HttpTransportConfig = {}) {
    this.createServer = createServer;
    this.config = config;
  }

  async connect(): Promise<void> {
    let port = 3000;
    if (this.config.port !== undefined) {
      port = this.config.port;
    } else if (process.env.PORT) {
      port = parseInt(process.env.PORT, 10);
      if (isNaN(port)) {
        throw new Error(`Invalid port: ${process.env.PORT}`);
      }
    }
    const host = this.config.host || '0.0.0.0';

    const transports = new Map<string, SSEServerTransport>();
    const servers = new Map<string, McpServer>();

    const httpServer = http.createServer(async (req, res) => {
      // CORS for n8n
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept, X-Baserow-Row-Id, X-Timezone');
      
      if (req.method === 'OPTIONS') {
        res.writeHead(200);
        res.end();
        return;
      }

      // Health check
      if (req.method === 'GET' && req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'healthy', timestamp: new Date().toISOString() }));
        return;
      }

      try {
        const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

        if (req.method === 'GET' && url.pathname === '/sse') {
          const profile = url.searchParams.get('profile') || undefined;
          logger.info({ profile: profile || 'dent' }, 'New SSE connection established');
          const mcpServer = this.createServer(profile);
          const transport = new SSEServerTransport('/messages', res);
          await mcpServer.connect(transport);
          
          transports.set(transport.sessionId, transport);
          servers.set(transport.sessionId, mcpServer);

          res.on('close', () => {
            logger.info({ sessionId: transport.sessionId }, 'SSE connection closed');
            transports.delete(transport.sessionId);
            
            const serverToClose = servers.get(transport.sessionId);
            if (serverToClose) {
              serverToClose.close().catch(err => logger.error({ err }, 'Error closing MCP server'));
              servers.delete(transport.sessionId);
            }
          });
          return;
        }

        if (req.method === 'POST' && (url.pathname === '/messages' || url.pathname === '/message')) {
          const sessionId = url.searchParams.get('sessionId');
          if (!sessionId) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Missing sessionId parameter' }));
            return;
          }

          const transport = transports.get(sessionId);
          if (!transport) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Session not found' }));
            return;
          }

          await transport.handlePostMessage(req, res);
          return;
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      } catch (error) {
        console.error('Error handling MCP request:', error);
        logger.error({ err: error, stack: error instanceof Error ? error.stack : undefined }, 'Error handling request');
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error', details: error instanceof Error ? error.message : String(error) },
            id: null,
          }));
        }
      }
    });

    httpServer.listen(port, host, () => {
      logger.info(`SSE GCal MCP Server listening on http://${host}:${port}`);
    });
  }
}