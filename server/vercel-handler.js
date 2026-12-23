// Shared Vercel handler for all API route files under api/.
// Each api/** route file re-exports this; the Express app does all the routing.
const app = require('./index.js');

let ready = false;

module.exports = async (req, res) => {
  if (!ready) {
    await app.init();
    ready = true;
  }
  return app(req, res);
};
