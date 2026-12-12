// Team 14 bookshelf: a small Express app for finding books on the shared shelf.
// Run: npm install, then node app.js, then open http://localhost:3000

const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.disable('x-powered-by');
app.use('/static', express.static(path.join(__dirname, 'public')));

const view = (name) => path.join(__dirname, 'views', name + '.html');

app.get('/', (req, res) => res.redirect('/search'));
app.get('/search', (req, res) => res.sendFile(view('search')));
app.get('/login', (req, res) => res.sendFile(view('login')));

// so we can check it's up during the demo
app.get('/health', (req, res) => res.send('ok'));

// Rory: the book routes go under /api/books (see README)

app.listen(PORT, () => {
  console.log(`bookshelf on http://localhost:${PORT}`);
});

module.exports = app;

// sessions WIP: login works but the cookie doesn't stick, next page I'm logged out again??
const session = require('express-session');
const sessionSecret = process.env.SESSION_SECRET || 'dev-only-not-a-real-secret';
app.use(session({ secret: sessionSecret, resave: false, saveUninitialized: false, cookie: { secure: true } }));
app.use(require('./auth').router); // TODO is secure: true the problem? we're on http locally
