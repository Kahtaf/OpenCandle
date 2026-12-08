import { createServer } from "node:http";

createServer((request, response) => {
  response.writeHead(request.url === "/health" ? 200 : 404);
  response.end();
}).listen(Number(process.env.OPENCANDLE_GUI_PORT), "127.0.0.1");
