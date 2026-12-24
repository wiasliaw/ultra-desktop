import { createServer, request as httpRequest } from "node:http";

const LOOPBACK = "127.0.0.1";

async function readBody(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

function readFrames(onMessage) {
  let buffer = "";
  return (chunk) => {
    buffer += chunk;
    const frames = buffer.split("\n\n");
    buffer = frames.pop();
    for (const frame of frames) {
      const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
      if (data) onMessage(JSON.parse(data));
    }
  };
}

/** Forwards each request to `target` with a new Host header, and logs both directions. `label` starts the number of each request. */
export async function startLoggingProxy(target, log, label = "#") {
  const upstream = new URL(target);
  let count = 0;
  const server = createServer(async (request, response) => {
    const id = `${label}${++count}`;
    const body = await readBody(request);
    log.request(id, request, body);
    const forward = httpRequest(upstream, { method: request.method, headers: { ...request.headers, host: upstream.host } }, (answer) => {
      const type = answer.headers["content-type"] ?? "";
      const isStream = type.includes("text/event-stream");
      log.response(id, answer.statusCode, isStream);
      response.writeHead(answer.statusCode, answer.headers);
      response.flushHeaders();
      const onStreamChunk = readFrames((message) => log.message(id, message));
      let json = "";
      answer.setEncoding("utf8");
      answer.on("data", (chunk) => {
        response.write(chunk);
        if (isStream) onStreamChunk(chunk);
        else json += chunk;
      });
      answer.on("end", () => {
        if (json && type.includes("application/json")) log.message(id, JSON.parse(json));
        response.end();
      });
      answer.on("error", () => response.destroy());
    });
    forward.on("error", () => response.destroy());
    response.on("close", () => {
      if (response.writableFinished) return;
      log.closed(id);
      forward.destroy();
    });
    forward.end(body);
  });
  await new Promise((resolve) => server.listen(0, LOOPBACK, resolve));
  return {
    url: `http://${LOOPBACK}:${server.address().port}${upstream.pathname}`,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
