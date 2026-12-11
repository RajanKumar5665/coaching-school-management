import { env } from '../../config/env.js';
import { ERROR_CODES } from '../../shared/constants/app.constants.js';
import { AppError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger/logger.js';

/**
 * Claude Messages API over plain HTTPS (no SDK package). One request per call: the PDF goes in as a base64
 * document block and the answer is constrained to a JSON schema (structured outputs). Refusals by the
 * model's safety classifiers are re-run on Anthropic's recommended fallback model server-side
 * (`fallbacks: "default"`); a refusal that still stands is reported, never guessed around.
 *
 * Nothing here logs the key, the document or the model's answer.
 */

const API_VERSION = '2026-10-21';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const MAX_TOKENS = 16_000;

const error = (statusCode, code, message) => new AppError(message, { statusCode, code });

export const isAiConfigured = () => Boolean(env.ANTHROPIC_API_KEY);

const unavailable = (message = 'The AI service is busy or unreachable. Try again in a few minutes.') =>
  error(503, ERROR_CODES.AI_UNAVAILABLE, message);

/**
 * Sends one PDF with instructions; returns { data, model, usage: { inputTokens, outputTokens } }.
 * `data` is the parsed JSON that matches `schema`.
 *
 * Errors (AppError): 503 AI_NOT_CONFIGURED, 503 AI_UNAVAILABLE (network, timeout, rate limit, overload,
 * provider error), 422 AI_DOCUMENT_REJECTED (the provider could not read the request, e.g. a damaged PDF or
 * too many pages), 422 AI_REFUSED (the model declined). A refusal or a cut-off answer still used tokens: the
 * error then carries `usage` and `model` so the caller can record them.
 */
export const generateFromPdf = async ({ pdf, system, prompt, schema, effort = 'medium' }) => {
  if (!isAiConfigured()) {
    throw error(503, ERROR_CODES.AI_NOT_CONFIGURED, 'The AI question generator is not set up on this server.');
  }

  const body = {
    model: env.ANTHROPIC_MODEL,
    max_tokens: MAX_TOKENS,
    fallbacks: 'default',
    system,
    output_config: { effort, format: { type: 'json_schema', schema } },
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') },
          },
          { type: 'text', text: prompt },
        ],
      },
    ],
  };

  let response;
  try {
    response = await fetch(`${env.ANTHROPIC_API_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': API_VERSION,
        'anthropic-beta': FALLBACK_BETA,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(env.AI_REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    logger.error('AI request failed', { reason: err?.name || 'network_error' });
    throw unavailable(
      err?.name === 'TimeoutError'
        ? 'The AI took too long to answer. Try a shorter PDF or fewer questions.'
        : undefined,
    );
  }

  const requestId = response.headers.get('request-id') || null;
  let json = null;
  try {
    json = await response.json();
  } catch {
    json = null;
  }

  if (!response.ok) {
    const type = json?.error?.type || null;
    logger.error('AI request rejected', { status: response.status, type, requestId });
    if (response.status === 401 || response.status === 403) {
      throw error(503, ERROR_CODES.AI_NOT_CONFIGURED, 'The AI service did not accept this server’s key.');
    }
    if (response.status === 400 || response.status === 413) {
      throw error(
        422,
        ERROR_CODES.AI_DOCUMENT_REJECTED,
        'The AI could not read this PDF. Check that it opens, is not password-protected and is not too long.',
      );
    }
    throw unavailable();
  }

  const usage = {
    inputTokens:
      (json?.usage?.input_tokens ?? 0) +
      (json?.usage?.cache_creation_input_tokens ?? 0) +
      (json?.usage?.cache_read_input_tokens ?? 0),
    outputTokens: json?.usage?.output_tokens ?? 0,
  };
  const model = typeof json?.model === 'string' ? json.model : env.ANTHROPIC_MODEL;
  const withUsage = (err) => Object.assign(err, { usage, model });

  if (json?.stop_reason === 'refusal') {
    logger.warn('AI declined a request', { category: json?.stop_details?.category ?? null, requestId });
    throw withUsage(
      error(
        422,
        ERROR_CODES.AI_REFUSED,
        'The AI declined to write questions from this document. Try another document or other instructions.',
      ),
    );
  }
  if (json?.stop_reason === 'max_tokens') {
    throw withUsage(unavailable('The AI answer was cut short. Ask for fewer questions.'));
  }

  const text = (Array.isArray(json?.content) ? json.content : [])
    .filter((block) => block?.type === 'text')
    .map((block) => block.text)
    .join('');
  try {
    return { data: JSON.parse(text), model, usage };
  } catch {
    logger.error('AI answer was not valid JSON', { requestId });
    throw withUsage(unavailable('The AI returned an unreadable answer. Try again.'));
  }
};
