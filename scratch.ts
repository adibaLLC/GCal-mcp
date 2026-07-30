import { GoogleCalendarMcpServer } from './src/server.js';
async function test() {
  process.env.BASEROW_URL = 'http://test';
  process.env.BASEROW_DATABASE_TOKEN = 'test';
  process.env.BASEROW_TABLE_ID = 'test';
  process.env.MASTER_ENCRYPTION_KEY = 'test';
  process.env.GOOGLE_CLIENT_ID = 'test';
  process.env.GOOGLE_CLIENT_SECRET = 'test';

  const config = { enabledTools: ['create-event'] };
  const server = new GoogleCalendarMcpServer(config);
  await server.initialize();
  const mcp = server.getServer();
  const listHandler = (mcp as any).server._requestHandlers.get('tools/list');
  const response = await listHandler({ method: 'tools/list' }, {});
  console.log(JSON.stringify(response, null, 2));
}
test().catch(console.error);
