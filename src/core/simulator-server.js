'use strict';
// The iOS simulator tools an assistant sees. Duo does the work; this only passes it on.
const { serve, duo } = require('./mcp');

const px = (d) => ({ type: 'number', description: d }); const x = px('Pixels from the left in the last picture'); const y = px('Pixels from the top in the last picture');
const what = { type: 'string', description: 'What it is, in a few words, for the user to follow along' };
const tool = (name, description, properties = {}, required = [], reads = false) => ({ name, description, inputSchema: { type: 'object', properties, required }, annotations: { readOnlyHint: reads, openWorldHint: false }, run: (args) => duo({ simulator: name, args }) });
serve('simulator', [
  tool('devices', 'List the iOS simulators (iPhone and iPad) on this Mac.', {}, [], true),
  tool('open', 'Start an iOS simulator inside Duo, where the user can watch and use it too. Use this to try, test or look at an iPhone or iPad app. Then build with xcodebuild for that simulator, open the app with run, and check it with look.', { device: { type: 'string', description: 'Name or id. Leave out to use one that is already on.' } }),
  tool('look', 'Take a picture of the simulator’s screen. Positions for tap and swipe are pixels in this picture.', {}, [], true),
  tool('run', 'Install and open a built app, or open one that is installed. Restarts it if it is running.', { app: { type: 'string', description: 'Path of the built .app, or a bundle id' } }, ['app']),
  tool('tap', 'Tap the screen.', { x, y, what, hold: { type: 'number', description: 'Seconds to hold, for a long press' } }, ['x', 'y', 'what']),
  tool('swipe', 'Drag a finger from one point to another. To scroll down, drag upwards.', { x, y, to_x: px('End, pixels from the left'), to_y: px('End, pixels from the top'), what }, ['x', 'y', 'to_x', 'to_y', 'what']),
  tool('type', 'Type into the field that has the cursor. Tap the field first.', { text: { type: 'string' }, what, submit: { type: 'boolean', description: 'Press Return afterwards' } }, ['text', 'what']),
  tool('press', 'Press the Home button or a key.', { key: { type: 'string', enum: ['home', 'return', 'escape', 'delete', 'tab', 'space', 'up', 'down', 'left', 'right'] } }, ['key']),
  tool('url', 'Open a web address or a link into an app.', { url: { type: 'string' } }, ['url']),
], { always: false });
