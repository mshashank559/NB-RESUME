// Vercel serverless entry point: catches every /api/* request.
// The Express app itself is unchanged; local dev still uses `node server/index.js`.
const serverless = require('serverless-http');
const app = require('../server/index.js');

const handler = serverless(app);
let ready = false;

module.exports = async (req, res) => {
  if (!ready) {
    await app.init();
    ready = true;
  }
  return handler(req, res);
};
