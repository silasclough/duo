'use strict';
// A tiny MCP tool server. The lead assistant calls it; it passes the tasks to Duo over a private socket.
const { serve, duo } = require('./mcp');

const models = JSON.parse(process.env.DUO_MODELS || '[]');
const TOOL = {
  name: 'delegate_tasks',
  description: 'Hand self-contained tasks to other AI models working in this same project folder, and get their written results back. Tasks in one call run at the same time, so never let two of them edit the same files. Helpers cannot see this conversation: put everything they need in the task. Check their work before relying on it.',
  inputSchema: {
    type: 'object',
    required: ['tasks'],
    properties: {
      tasks: {
        type: 'array', minItems: 1, maxItems: 6,
        items: {
          type: 'object', required: ['title', 'task'],
          properties: {
            title: { type: 'string', description: 'A few words naming the task' },
            task: { type: 'string', description: 'Full instructions, including file paths and what to report back' },
            model: { type: 'string', enum: models.map((m) => m.id), description: `Leave out to use the user's chosen helper. Options: ${models.map((m) => `${m.id} (${m.name})`).join(', ')}` },
            can_edit: { type: 'boolean', description: 'True only if this helper should change files. Default false.' },
          },
        },
      },
    },
  },
};

serve('duo', [{ ...TOOL, run: (a) => duo({ tasks: a.tasks }) }]);
