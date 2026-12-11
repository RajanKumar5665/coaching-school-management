import http from 'node:http';

/**
 * A local stand-in for the Claude Messages API, so the AI generator runs its real HTTP path in tests.
 * Import this module BEFORE anything that loads src/config/env.js: it points the server at the stub (the
 * env object is frozen once loaded). Each test queues the answers the stub gives, in order.
 */
export const AI_STUB_PORT = 47_911;
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
process.env.ANTHROPIC_API_BASE_URL = `http://127.0.0.1:${AI_STUB_PORT}`;
process.env.AI_PRACTICE_DAILY_LIMIT = '3';
process.env.AI_BANK_MONTHLY_LIMIT = '4';

/** A successful answer with the given JSON (as the model's text block). */
export const aiAnswer = (data, { stopReason = 'end_turn', inputTokens = 1200, outputTokens = 800 } = {}) => ({
  status: 200,
  body: {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }],
    stop_reason: stopReason,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
  },
});

export const aiError = (status, type = 'invalid_request_error') => ({
  status,
  body: { type: 'error', error: { type, message: 'stub error' } },
});

export const startAiStub = async () => {
  const queue = [];
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = null;
      }
      requests.push({ path: req.url, headers: req.headers, body });
      const next = queue.shift() ?? aiError(500, 'api_error');
      res.writeHead(next.status, { 'content-type': 'application/json', 'request-id': 'req_test' });
      res.end(JSON.stringify(next.body));
    });
  });
  await new Promise((resolve) => server.listen(AI_STUB_PORT, '127.0.0.1', resolve));
  return { queue, requests, close: () => new Promise((resolve) => server.close(resolve)) };
};
