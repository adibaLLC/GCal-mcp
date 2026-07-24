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
  private server: McpServer;
  private config: HttpTransportConfig;

  constructor(server: McpServer, config: HttpTransportConfig = {}) {
    this.server = server;
    this.config = config;
  }

  async connect(): Promise<void> {
    const port = this.config.port || process.env.PORT ? parseInt(process.env.PORT as string, 10) : 3000;
    const host = this.config.host || '0.0.0.0';

    const transports = new Map<string, SSEServerTransport>();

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
          logger.info('New SSE connection established');
          const transport = new SSEServerTransport('/messages', res);
          await this.server.connect(transport);
          transports.set(transport.sessionId, transport);

          res.on('close', () => {
            logger.info({ sessionId: transport.sessionId }, 'SSE connection closed');
            transports.delete(transport.sessionId);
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