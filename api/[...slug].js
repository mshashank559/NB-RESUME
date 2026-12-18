// Vercel serverless entry point: catches every /api/* request.
// Exporting the Express app directly works because Vercel Node functions
// call the exported handler with (req, res) - exactly what Express expects.
// Local dev still uses `node server/index.js`.
const app = require('../server/index.js');

let ready = false;

module.exports = async (req, res) => {
  if (!ready) {
    await app.init();
    ready = true;
  }
  return app(req, res);
};
