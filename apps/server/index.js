import dotenv from 'dotenv';
dotenv.config();

import http from 'http';
import ConnectDB from './config/db.js';
import validateEnv from './config/validateEnv.js';
import app from './app.js';
import { initChatSocket } from './sockets/chat.socket.js';
import { startEmailWorker, shouldRunWorkerInApi } from './workers/emailWorker.js';

validateEnv();
ConnectDB();

const httpServer = http.createServer(app);
initChatSocket(httpServer);

// One process for API + email jobs on hosts without a free worker plan.
if (shouldRunWorkerInApi()) {
  startEmailWorker();
}

httpServer.listen(process.env.PORT || 5000, () => {
  console.log(`Server is running on port ${process.env.PORT || 5000}`);
});
