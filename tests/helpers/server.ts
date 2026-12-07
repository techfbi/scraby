import http from "node:http";
import type { AddressInfo } from "node:net";

export type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

export interface TestServer {
  url: string;
  port: number;
  hits: string[];
  close: () => Promise<void>;
}

/** Starts a local HTTP server on a random port with a route table */
export const startServer = async (routes: Record<string, Handler>): Promise<TestServer> => {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    const path = req.url ?? "/";
    hits.push(path);
    const handler = routes[path] ?? routes["*"];
    if (handler) return handler(req, res);
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

export const html =
  (body: string, status = 200, headers: Record<string, string> = {}): Handler =>
  (_req, res) => {
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
    res.end(body);
  };

export interface TestProxy {
  url: string;
  connects: string[];
  close: () => Promise<void>;
}

/**
 * A tiny CONNECT proxy. Whatever host the client asks for, it tunnels to
 * 127.0.0.1:targetPort, so tests can pretend to reach public hosts.
 * With auth set, it demands that Proxy-Authorization header.
 */
export const startConnectProxy = async (targetPort: number, auth?: string): Promise<TestProxy> => {
  const net = await import("node:net");
  const connects: string[] = [];
  const authorized = (req: http.IncomingMessage): boolean =>
    !auth || req.headers["proxy-authorization"] === `Basic ${Buffer.from(auth).toString("base64")}`;

  // Plain forward proxying for http:// targets ("GET http://host/path")
  const server = http.createServer((req, res) => {
    const target = new URL(req.url ?? "/");
    connects.push(target.host.includes(":") ? target.host : `${target.host}:80`);
    if (!authorized(req)) {
      res.writeHead(407);
      return res.end();
    }
    const upstream = http.request(
      { host: "127.0.0.1", port: targetPort, path: target.pathname + target.search, method: req.method, headers: req.headers },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  // Tunnels for https:// targets
  server.on("connect", (req, socket, head) => {
    connects.push(req.url ?? "");
    if (!authorized(req)) {
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
      return;
    }
    const upstream = net.connect(targetPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    connects,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};
