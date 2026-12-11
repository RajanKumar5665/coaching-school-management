// Pure rules for online questions: how a question is stored, what a student's answer looks like, and how it
// is graded. No database access, so they are unit-tested directly.

export const QUESTION_TYPES = Object.freeze(['SINGLE', 'MULTIPLE', 'TRUE_FALSE', 'NUMERIC']);
const KEYS = 'ABCDEFGH';

const fail = (message) => Object.assign(new Error(message), { invalidQuestion: true });

/**
 * Bank input -> stored { options, answer }. Choice questions take option texts and the correct option
 * letters (A, B, ...); true/false takes a boolean; numeric takes a value and an optional tolerance.
 */
export const buildQuestion = ({ questionType, options = [], correct }) => {
  switch (questionType) {
    case 'SINGLE':
    case 'MULTIPLE': {
      const texts = options.map((o) => String(o ?? '').trim());
      if (texts.length < 2 || texts.length > 8) throw fail('Give between 2 and 8 options.');
      if (texts.some((t) => !t)) throw fail('Options cannot be empty.');
      if (new Set(texts.map((t) => t.toLowerCase())).size !== texts.length) throw fail('Options must differ.');
      const keys = texts.map((_, i) => KEYS[i]);
      const picked = [...new Set([].concat(correct ?? []).map((k) => String(k).toUpperCase()))];
      if (picked.length === 0 || picked.some((k) => !keys.includes(k))) throw fail('Mark the correct option(s).');
      if (questionType === 'SINGLE' && picked.length !== 1) throw fail('A single-choice question has one answer.');
      return {
        options: texts.map((text, i) => ({ key: keys[i], text })),
        answer: questionType === 'SINGLE' ? { key: picked[0] } : { keys: picked.sort() },
      };
    }
    case 'TRUE_FALSE':
      if (typeof correct !== 'boolean') throw fail('Choose whether the statement is true or false.');
      return { options: [], answer: { value: correct } };
    case 'NUMERIC': {
      const value = Number(correct?.value);
      const tolerance = Number(correct?.tolerance ?? 0);
      if (!Number.isFinite(value)) throw fail('Give the numeric answer.');
      if (!Number.isFinite(tolerance) || tolerance < 0) throw fail('The tolerance cannot be negative.');
      return { options: [], answer: { value, tolerance } };
    }
    default:
      throw fail('Unknown question type.');
  }
};

/**
 * A student's answer -> its stored form, or null for "no answer" (clears it). Throws when the shape does
 * not fit the question (wrong option letter, not a number, ...).
 */
export const normalizeAnswer = (question, input) => {
  if (input == null) return null;
  const keys = (question.options ?? []).map((o) => o.key);
  switch (question.questionType) {
    case 'SINGLE': {
      if (input.key == null || input.key === '') return null;
      const key = String(input.key).toUpperCase();
      if (!keys.includes(key)) throw fail('Choose one of the options.');
      return { key };
    }
    case 'MULTIPLE': {
      const picked = [...new Set([].concat(input.keys ?? []).map((k) => String(k).toUpperCase()))];
      if (picked.length === 0) return null;
      if (picked.some((k) => !keys.includes(k))) throw fail('Choose from the options.');
      return { keys: picked.sort() };
    }
    case 'TRUE_FALSE':
      if (input.value == null) return null;
      if (typeof input.value !== 'boolean') throw fail('Answer true or false.');
      return { value: input.value };
    case 'NUMERIC': {
      if (input.value == null || input.value === '') return null;
      const value = Number(input.value);
      if (!Number.isFinite(value)) throw fail('Enter a number.');
      return { value };
    }
    default:
      throw fail('Unknown question type.');
  }
};

/** 'CORRECT', 'WRONG' or 'UNANSWERED'. Multiple choice is all-or-nothing (the exact set of options). */
export const judge = (question, answer) => {
  if (!answer) return 'UNANSWERED';
  const right = question.answer;
  switch (question.questionType) {
    case 'SINGLE':
      return answer.key === right.key ? 'CORRECT' : 'WRONG';
    case 'MULTIPLE':
      return answer.keys?.length === right.keys.length && answer.keys.every((k, i) => k === right.keys[i])
        ? 'CORRECT'
        : 'WRONG';
    case 'TRUE_FALSE':
      return answer.value === right.value ? 'CORRECT' : 'WRONG';
    case 'NUMERIC':
      return Math.abs(Number(answer.value) - right.value) <= (right.tolerance ?? 0) + 1e-9 ? 'CORRECT' : 'WRONG';
    default:
      return 'WRONG';
  }
};

/**
 * Score of an attempt: marks for each correct answer, minus negative marks for each wrong one; no answer
 * scores nothing. The raw score may be negative; the paper's marks are the score clamped to 0..maximum.
 */
export const gradeAttempt = (questions, answersById) => {
  let score = 0;
  let correct = 0;
  let wrong = 0;
  let unanswered = 0;
  for (const q of questions) {
    const verdict = judge(q, answersById.get(q.id) ?? null);
    if (verdict === 'CORRECT') {
      correct += 1;
      score += Number(q.marks);
    } else if (verdict === 'WRONG') {
      wrong += 1;
      score -= Number(q.negativeMarks);
    } else {
      unanswered += 1;
    }
  }
  return { score: Math.round(score * 100) / 100, correct, wrong, unanswered };
};

export const marksFromScore = (score, maxMarks) => Math.min(Math.max(score, 0), maxMarks);

/** Fisher-Yates with an injectable random source (tests pass a fixed one). */
export const shuffled = (items, random = Math.random) => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};
