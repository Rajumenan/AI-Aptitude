import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

describe('AI Question Generation Engine (aiService)', () => {
  let originalGeminiKey;

  beforeEach(() => {
    originalGeminiKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
  });

  afterEach(() => {
    if (originalGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = originalGeminiKey;
    } else {
      delete process.env.GEMINI_API_KEY;
    }
    vi.restoreAllMocks();
  });

  const levels = ['Basic', 'Intermediate', 'Advance', 'Company Related', 'Government Exams'];

  it.each(levels)(
    'generates 10 unique, well-formed questions with 4 distinct options for %s level (fallback engine)',
    async (level) => {
      const { generateAIQuestion } = require('./services/aiService');
      const asked = [];

      for (let i = 0; i < 10; i++) {
        const q = await generateAIQuestion(level, asked);

        expect(q).toBeDefined();
        expect(typeof q.questionText).toBe('string');
        expect(q.questionText.trim().length).toBeGreaterThan(10);

        // Verify 4 options (A, B, C, D) and optionsList match
        expect(q.options).toBeDefined();
        expect(['A', 'B', 'C', 'D']).toContain(q.correctOption);
        expect(q.optionsList).toHaveLength(4);
        expect(Object.keys(q.options)).toEqual(['A', 'B', 'C', 'D']);

        const optionValues = [q.options.A, q.options.B, q.options.C, q.options.D];
        expect(optionValues).toEqual(q.optionsList);

        // Ensure all 4 options are strictly unique
        expect(new Set(optionValues).size).toBe(4);

        // Ensure correctOptionIndex matches correctOption letter
        const letters = ['A', 'B', 'C', 'D'];
        expect(letters[q.correctOptionIndex]).toBe(q.correctOption);
        expect(q.options[q.correctOption]).toBeDefined();

        // Ensure no floating point artifacts like 99.00000000000001
        expect(q.questionText).not.toMatch(/000000|999999/);
        for (const opt of optionValues) {
          expect(opt).not.toMatch(/000000|999999/);
        }

        expect(typeof q.explanation).toBe('string');
        expect(q.explanation.length).toBeGreaterThan(5);
        expect(typeof q.topic).toBe('string');
        expect(q.topic.length).toBeGreaterThan(0);

        asked.push(q);
      }

      // Verify all 10 question texts are unique within the session
      const uniqueTexts = new Set(asked.map((q) => q.questionText.trim().toLowerCase()));
      expect(uniqueTexts.size).toBe(10);
    }
  );

  it('parses valid Gemini API JSON array response and formats options cleanly', async () => {
    const sdk = require('@google/generative-ai');
    const generateContentMock = vi.fn().mockResolvedValue({
      response: {
        text: () =>
          JSON.stringify([
            {
              questionText: 'What is 15% of 200?',
              options: ['25', '30', '35', '40'],
              correctOptionIndex: 1,
              explanation: '15% of 200 = (15/100) * 200 = 30.',
              topic: 'Percentages',
            },
          ]),
      },
    });

    vi.spyOn(sdk.GoogleGenerativeAI.prototype, 'getGenerativeModel').mockReturnValue({
      generateContent: generateContentMock,
    });

    process.env.GEMINI_API_KEY = 'fake-test-key';
    const { generateAIQuestion } = require('./services/aiService');
    const q = await generateAIQuestion('Basic', []);

    expect(generateContentMock).toHaveBeenCalledTimes(1);
    expect(q.questionText).toBe('What is 15% of 200?');
    expect(q.options).toEqual({ A: '25', B: '30', C: '35', D: '40' });
    expect(q.correctOption).toBe('B');
    expect(q.correctOptionIndex).toBe(1);
    expect(q.topic).toBe('Percentages');
  });

  it('retries when Gemini returns a duplicate question and falls back after max retries', async () => {
    const sdk = require('@google/generative-ai');
    const duplicateQuestion = 'In a class of 100 students, 40% are girls. How many boys are in the class?';
    const generateContentMock = vi.fn().mockResolvedValue({
      response: {
        text: () =>
          JSON.stringify([
            {
              questionText: duplicateQuestion,
              options: ['40', '50', '60', '70'],
              correctOptionIndex: 2,
              explanation: '60% of 100 is 60.',
              topic: 'Percentages',
            },
          ]),
      },
    });

    vi.spyOn(sdk.GoogleGenerativeAI.prototype, 'getGenerativeModel').mockReturnValue({
      generateContent: generateContentMock,
    });

    process.env.GEMINI_API_KEY = 'fake-test-key';
    const { generateAIQuestion } = require('./services/aiService');
    const q = await generateAIQuestion('Basic', [duplicateQuestion]);

    expect(generateContentMock).toHaveBeenCalledTimes(3);
    expect(q.questionText).not.toBe(duplicateQuestion);
    expect(new Set(q.optionsList).size).toBe(4);
  });

  it('rejects Gemini output with duplicate options and falls back cleanly', async () => {
    const sdk = require('@google/generative-ai');
    const generateContentMock = vi.fn().mockResolvedValue({
      response: {
        text: () =>
          JSON.stringify([
            {
              questionText: 'Broken duplicate option question?',
              options: ['40', '40', '50', '60'],
              correctOptionIndex: 0,
              explanation: 'Duplicate options test.',
              topic: 'Percentages',
            },
          ]),
      },
    });

    vi.spyOn(sdk.GoogleGenerativeAI.prototype, 'getGenerativeModel').mockReturnValue({
      generateContent: generateContentMock,
    });

    process.env.GEMINI_API_KEY = 'fake-test-key';
    const { generateAIQuestion } = require('./services/aiService');
    const q = await generateAIQuestion('Basic', []);

    expect(generateContentMock).toHaveBeenCalledTimes(3);
    expect(new Set(q.optionsList).size).toBe(4);
  });

  it('generates hints for levels 1, 2, and 3', async () => {
    const { generateHint } = require('./services/aiService');
    const opts = { A: '10', B: '20', C: '30', D: '40' };

    for (const num of [1, 2, 3]) {
      const res = await generateHint('Sample question?', opts, num);
      expect(res).toBeDefined();
      expect(typeof res.hint).toBe('string');
      expect(res.hint.length).toBeGreaterThan(10);
    }
  });

  it('generates performance analysis with recommended next level', async () => {
    const { analyzePerformance } = require('./services/aiService');

    const highAnalysis = await analyzePerformance({
      level: 'Basic',
      score: 9,
      totalQuestions: 10,
      questions: [],
      answers: [],
    });
    expect(highAnalysis.recommendedNextLevel).toBe('Intermediate');
    expect(Array.isArray(highAnalysis.strongTopics)).toBe(true);
    expect(Array.isArray(highAnalysis.weakTopics)).toBe(true);
    expect(Array.isArray(highAnalysis.learningSuggestions)).toBe(true);

    const lowAnalysis = await analyzePerformance({
      level: 'Advance',
      score: 3,
      totalQuestions: 10,
      questions: [],
      answers: [],
    });
    expect(lowAnalysis.recommendedNextLevel).toBe('Intermediate');
  });
});
