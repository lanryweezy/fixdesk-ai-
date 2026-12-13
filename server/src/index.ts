import { createFixDeskServer } from './app';

const port = Number(process.env.PORT || 4000);
const server = createFixDeskServer();

server.listen(port).then((boundPort) => {
  console.log(`[FixDesk Server] Listening on http://localhost:${boundPort}`);
  console.log(`[FixDesk Server] WebSocket hub ready at ws://localhost:${boundPort}/ws`);
});

process.on('SIGINT', async () => {
  await server.close();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await server.close();
  process.exit(0);
});
