import {
  AddressInfo,
  createServer as netCreateServer,
  Server,
  Socket,
} from 'net';
import { JsonSocket } from '../../helpers/json-socket.js';

export const ip = '127.0.0.1';

export function createServer(callback: (err?: any, server?: Server) => void) {
  const server = netCreateServer();
  // A server without a host can get a port another process holds on `ip`
  server.listen(0, ip);

  server.on('listening', () => {
    callback(null, server);
  });

  server.on('error', (err: any) => {
    callback(err);
  });
}

export function createClient(
  server: Server,
  callback: (
    err?: any,
    clientSocket?: JsonSocket,
    serverSocket?: JsonSocket,
  ) => void,
) {
  const clientSocket = new JsonSocket(new Socket());

  const address = server.address();
  if (!address) {
    throw new Error('server.address() returned null');
  }
  const port = (address as AddressInfo).port;

  clientSocket.connect(port, ip);

  clientSocket.on('error', (err: any) => {
    callback(err);
  });

  server.once('connection', socket => {
    const serverSocket = new JsonSocket(socket);
    callback(null, clientSocket, serverSocket);
  });
}

export function createServerAndClient(
  callback: (
    err?: any,
    server?: Server,
    clientSocket?: JsonSocket,
    serverSocket?: JsonSocket,
  ) => void,
) {
  createServer((serverErr, server) => {
    if (serverErr) {
      return callback(serverErr);
    }

    createClient(server!, (clientErr, clientSocket, serverSocket) => {
      if (clientErr) {
        return callback(clientErr);
      }

      callback(null, server, clientSocket, serverSocket);
    });
  });
}

export function range(start: number, end: number) {
  const r = [] as number[];
  for (let i = start; i <= end; i++) {
    r.push(i);
  }
  return r;
}
