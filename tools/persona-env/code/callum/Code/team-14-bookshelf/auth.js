// Passwords for the bookshelf, hashed with bcrypt. Never store the plain one.
// Users live in memory until Rory's database is in, so a restart forgets them.

const bcrypt = require('bcrypt');

const SALT_ROUNDS = 10;
const MIN_LENGTH = 8;
const MAX_LENGTH = 72; // bcrypt only looks at the first 72 bytes

const users = new Map(); // username -> { id, username, hash }
let nextId = 1;

function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

function checkPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

async function createUser(username, password) {
  username = String(username || '').trim().toLowerCase();
  if (!username) throw new Error('Username is required');
  if (users.has(username)) throw new Error('That username is taken');
  if (String(password || '').length < MIN_LENGTH) {
    throw new Error(`Password must be at least ${MIN_LENGTH} characters`);
  }
  if (String(password).length > MAX_LENGTH) throw new Error('Password is too long');
  const user = { id: nextId++, username, hash: await hashPassword(password) };
  users.set(username, user);
  return { id: user.id, username: user.username };
}

// Returns the user if the password matches, else null. Same answer for a
// wrong username and a wrong password, so nobody can fish for usernames.
async function verifyLogin(username, password) {
  const user = users.get(String(username || '').trim().toLowerCase());
  if (!user) return null;
  const ok = await checkPassword(String(password || ''), user.hash);
  return ok ? { id: user.id, username: user.username } : null;
}

// a demo account for Thursday, password from the env so it's not in git
if (process.env.DEMO_PASSWORD) {
  createUser('demo', process.env.DEMO_PASSWORD).catch((err) => console.error(err.message));
}

module.exports = { hashPassword, checkPassword, createUser, verifyLogin };

// --- sessions (WIP) ---
const router = require('express').Router();

router.post('/login', async (req, res) => {
  const user = await verifyLogin(req.body.username, req.body.password);
  if (!user) return res.status(401).send('Wrong username or password');
  req.session.userId = user.id;
  res.redirect('/search'); // userId is set here but the next request has no session?
});

router.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/login')));

function requireLogin(req, res, next) {
  if (req.session && req.session.userId) return next();
  res.redirect('/login');
}

module.exports.router = router;
module.exports.requireLogin = requireLogin;
