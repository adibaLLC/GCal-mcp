import { GoogleCalendarMcpServer } from './build/server.js';
import { ServerConfig } from './build/config/TransportConfig.js';
const config = { enabledTools: ['list-calendars'] };
const server = new GoogleCalendarMcpServer(config);
// Bypass start(), just call initialize() to register tools
await server.initialize();
const mcp = server.getServer();
const tools = await mcp.server._requestHandlers.get('tools/list')({}, {});
console.log(JSON.stringify(tools, null, 2));
