'use strict';
// The browser tools an assistant sees. Duo does the work in its own window; this only passes it on.
const { serve, duo } = require('./mcp');

const ref = { type: 'integer', description: 'The number in square brackets from the page text' };
const what = { type: 'string', description: 'What it is, in a few words, for the user to follow along' };
const tool = (name, description, properties = {}, required = [], reads = false) => ({
  name, description, inputSchema: { type: 'object', properties, required }, annotations: { readOnlyHint: reads, openWorldHint: true },
  run: (args) => duo({ browser: name, args }),
});
serve('browser', [
  tool('open', 'Open a web page in Duo’s built-in browser, which the user can watch, and read it. Works for websites, for local pages such as localhost:3000, and for page files in the project, by their path, such as design/index.html. When you make or change a page or a visual design in the project, open its file here so the user sees it; it then refreshes by itself with every change, and a screenshot shows you how it looks. You can use the page freely without asking, but check with the user before anything that buys, sends, publishes or deletes something, unless they asked for exactly that. The user does sign-ins themselves.', { url: { type: 'string' } }, ['url'], true),
  tool('read', 'Read the open page as text. Everything that can be clicked or filled in has a number like [12].', { from: { type: 'integer', description: 'Start at this character, to read on in a long page' } }, [], true),
  tool('click', 'Click something on the page.', { ref, what, accept_dialog: { type: 'boolean', description: 'Answer yes if the page then asks for confirmation. Default false.' } }, ['ref', 'what']),
  tool('type', 'Fill in a field, replacing what is in it, or choose an option from a menu.', { ref, what, text: { type: 'string' }, submit: { type: 'boolean', description: 'Press Return afterwards' } }, ['ref', 'what', 'text']),
  tool('press', 'Press a key: Enter, Tab, Escape, Space, Backspace, Delete, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, PageUp, PageDown, Home or End.', { key: { type: 'string' } }, ['key']),
  tool('scroll', 'Scroll one screen, for pages that load more as you go.', { direction: { type: 'string', enum: ['down', 'up'] } }, ['direction'], true),
  tool('back', 'Go back to the previous page.', {}, [], true),
  ...(process.env.DUO_PICTURES === '0' ? [] : [tool('screenshot', 'Take a picture of what the page looks like now. Use read for text; use this for layout and looks.', {}, [], true)]),
]);
