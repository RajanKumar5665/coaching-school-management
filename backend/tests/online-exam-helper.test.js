import { describe, expect, it } from 'vitest';

import {
  buildQuestion,
  gradeAttempt,
  judge,
  marksFromScore,
  normalizeAnswer,
  shuffled,
} from '../src/modules/examination/online-exam.helper.js';

const single = buildQuestion({ questionType: 'SINGLE', options: ['2', '3', '4'], correct: 'c' });
const multiple = buildQuestion({ questionType: 'MULTIPLE', options: ['Red', 'Blue', 'Square'], correct: ['B', 'A'] });

describe('online question rules', () => {
  it('stores choice questions as lettered options with the answer keys', () => {
    expect(single).toEqual({
      options: [
        { key: 'A', text: '2' },
        { key: 'B', text: '3' },
        { key: 'C', text: '4' },
      ],
      answer: { key: 'C' },
    });
    expect(multiple.answer).toEqual({ keys: ['A', 'B'] });
    expect(buildQuestion({ questionType: 'TRUE_FALSE', correct: false })).toEqual({
      options: [],
      answer: { value: false },
    });
    expect(buildQuestion({ questionType: 'NUMERIC', correct: { value: 9.81, tolerance: 0.01 } }).answer).toEqual({
      value: 9.81,
      tolerance: 0.01,
    });
  });

  it('refuses malformed questions', () => {
    const bad = [
      { questionType: 'SINGLE', options: ['Only one'], correct: 'A' },
      { questionType: 'SINGLE', options: ['Same', 'same'], correct: 'A' },
      { questionType: 'SINGLE', options: ['x', 'y'], correct: ['A', 'B'] },
      { questionType: 'SINGLE', options: ['x', 'y'], correct: 'C' },
      { questionType: 'MULTIPLE', options: ['x', ' '], correct: ['A'] },
      { questionType: 'TRUE_FALSE', correct: 'yes' },
      { questionType: 'NUMERIC', correct: { value: 'abc' } },
      { questionType: 'NUMERIC', correct: { value: 1, tolerance: -1 } },
      { questionType: 'ESSAY', correct: 'x' },
    ];
    for (const input of bad) expect(() => buildQuestion(input), JSON.stringify(input)).toThrow();
    try {
      buildQuestion(bad[0]);
    } catch (err) {
      expect(err.invalidQuestion).toBe(true);
    }
  });

  it('normalizes answers and treats blanks as no answer', () => {
    const q = { questionType: 'SINGLE', ...single };
    expect(normalizeAnswer(q, { key: 'b' })).toEqual({ key: 'B' });
    expect(normalizeAnswer(q, { key: '' })).toBeNull();
    expect(normalizeAnswer(q, null)).toBeNull();
    expect(() => normalizeAnswer(q, { key: 'Z' })).toThrow();
    const m = { questionType: 'MULTIPLE', ...multiple };
    expect(normalizeAnswer(m, { keys: ['c', 'a', 'a'] })).toEqual({ keys: ['A', 'C'] });
    expect(normalizeAnswer(m, { keys: [] })).toBeNull();
    expect(normalizeAnswer({ questionType: 'NUMERIC' }, { value: '12.5' })).toEqual({ value: 12.5 });
    expect(() => normalizeAnswer({ questionType: 'NUMERIC' }, { value: 'twelve' })).toThrow();
    expect(() => normalizeAnswer({ questionType: 'TRUE_FALSE' }, { value: 'true' })).toThrow();
  });

  it('judges multiple choice all-or-nothing and numeric within tolerance', () => {
    const m = { questionType: 'MULTIPLE', ...multiple };
    expect(judge(m, { keys: ['A', 'B'] })).toBe('CORRECT');
    expect(judge(m, { keys: ['A'] })).toBe('WRONG');
    expect(judge(m, { keys: ['A', 'B', 'C'] })).toBe('WRONG');
    const n = { questionType: 'NUMERIC', answer: { value: 9.81, tolerance: 0.01 } };
    expect(judge(n, { value: 9.8 })).toBe('CORRECT');
    expect(judge(n, { value: 9.7 })).toBe('WRONG');
    expect(judge(n, null)).toBe('UNANSWERED');
  });

  it('scores with negative marking and clamps the paper marks to 0..max', () => {
    const questions = [
      { id: 'q1', questionType: 'SINGLE', ...single, marks: 4, negativeMarks: 1 },
      { id: 'q2', questionType: 'TRUE_FALSE', answer: { value: true }, marks: 2, negativeMarks: 0.5 },
      { id: 'q3', questionType: 'MULTIPLE', ...multiple, marks: 3, negativeMarks: 0 },
    ];
    const answers = new Map([
      ['q1', { key: 'C' }],
      ['q2', { value: false }],
    ]);
    expect(gradeAttempt(questions, answers)).toEqual({ score: 3.5, correct: 1, wrong: 1, unanswered: 1 });
    expect(gradeAttempt(questions, new Map([['q1', { key: 'A' }]])).score).toBe(-1);
    expect(marksFromScore(-1, 9)).toBe(0);
    expect(marksFromScore(12, 9)).toBe(9);
    expect(marksFromScore(3.5, 9)).toBe(3.5);
  });

  it('shuffles without losing or duplicating items', () => {
    const items = ['a', 'b', 'c', 'd', 'e'];
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const out = shuffled(items, random);
    expect([...out].sort()).toEqual(items);
    expect(items).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
