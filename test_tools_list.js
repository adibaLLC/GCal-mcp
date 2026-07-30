import { GoogleCalendarMcpServer } from './build/server.js';
const config = { enabledTools: ['create-event'] };
const server = new GoogleCalendarMcpServer(config);
await server.initialize();
const mcp = server.getServer();
const listHandler = mcp.server._requestHandlers.get('tools/list');
const response = await listHandler({}, {});
console.log(JSON.stringify(response, null, 2));
