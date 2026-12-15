import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const jwt = require('jsonwebtoken');

const User = require('./models/User');
const QuizSession = require('./models/QuizSession');
const Result = require('./models/Result');
const Leaderboard = require('./models/Leaderboard');
const Certificate = require('./models/Certificate');
const Notification = require('./models/Notification');
const app = require('./server');

describe('Quiz API & Question Generation Flow', () => {
  const userId = '507f1f77bcf86cd799439011';
  const authToken = jwt.sign(
    { id: userId },
    process.env.JWT_SECRET || 'super_secret_access_token_key_12345',
    { expiresIn: '1h' }
  );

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

  it('rejects unauthenticated requests to quiz endpoints', async () => {
    const res = await request(app).post('/api/quiz/start').send({ level: 'Basic' });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('returns 400 when starting a quiz without a level', async () => {
    vi.spyOn(User, 'findById').mockResolvedValue({
      _id: userId,
      username: 'tester',
      email: 'tester@example.com',
    });

    const res = await request(app)
      .post('/api/quiz/start')
      .set('Authorization', `Bearer ${authToken}`)
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('starts a quiz, generates question 1 without leaking answer, and supports advancing through 10 questions', async () => {
    const mockUser = {
      _id: userId,
      username: 'quizTester',
      email: 'quiz@example.com',
      tokens: 100,
      currentStreak: 2,
      longestStreak: 4,
      lastQuizDate: null,
    };

    vi.spyOn(User, 'findById').mockImplementation(() => ({
      select: vi.fn().mockResolvedValue(mockUser),
      then: (resolve) => resolve(mockUser),
    }));
    vi.spyOn(User, 'findByIdAndUpdate').mockImplementation(() => ({
      select: vi.fn().mockResolvedValue({ ...mockUser, tokens: 102 }),
    }));

    // Stateful in-memory session mock
    let activeSession = null;
    vi.spyOn(QuizSession, 'updateMany').mockResolvedValue({ modifiedCount: 0 });
    vi.spyOn(QuizSession, 'find').mockImplementation(() => ({
      sort: () => ({
        limit: () => ({
          select: vi.fn().mockResolvedValue([]),
        }),
      }),
    }));
    vi.spyOn(QuizSession, 'create').mockImplementation(async (doc) => {
      activeSession = {
        _id: '507f1f77bcf86cd799439099',
        ...doc,
        status: 'in-progress',
        save: vi.fn().mockResolvedValue(true),
      };
      return activeSession;
    });
    vi.spyOn(QuizSession, 'findOne').mockImplementation(async () => activeSession);

    vi.spyOn(Result, 'create').mockImplementation(async (doc) => ({
      _id: '507f1f77bcf86cd799439088',
      ...doc,
    }));
    vi.spyOn(Leaderboard, 'findOne').mockResolvedValue(null);
    vi.spyOn(Leaderboard, 'create').mockImplementation(async (doc) => ({
      ...doc,
      save: vi.fn().mockResolvedValue(true),
    }));
    vi.spyOn(Certificate, 'create').mockImplementation(async (doc) => doc);
    vi.spyOn(Notification, 'create').mockImplementation(async (doc) => doc);

    // 1. Start quiz
    const startRes = await request(app)
      .post('/api/quiz/start')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ level: 'Basic' });

    expect(startRes.status).toBe(201);
    expect(startRes.body.success).toBe(true);
    expect(startRes.body.currentQuestionNumber).toBe(1);
    expect(startRes.body.question.questionText).toBeTruthy();
    expect(Object.keys(startRes.body.question.options)).toEqual(['A', 'B', 'C', 'D']);
    // Correct answer & explanation must NOT be exposed during active quiz
    expect(startRes.body.question.correctOption).toBeUndefined();
    expect(startRes.body.question.explanation).toBeUndefined();

    // 2. Request hint #1
    const hintRes = await request(app)
      .post('/api/quiz/hint')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ hintNumber: 1 });

    expect(hintRes.status).toBe(200);
    expect(hintRes.body.success).toBe(true);
    expect(hintRes.body.tokensSpent).toBe(30);
    expect(hintRes.body.hint).toBeTruthy();

    // 3. Submit answers for all 10 questions (answering correctly each time)
    for (let idx = 0; idx < 10; idx++) {
      const correctAns = activeSession.questions[idx].correctOption;
      const submitRes = await request(app)
        .post('/api/quiz/submit-answer')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ answer: correctAns, questionIndex: idx });

      expect(submitRes.status).toBe(200);
      expect(submitRes.body.success).toBe(true);
      expect(submitRes.body.isCorrect).toBe(true);

      if (idx < 9) {
        expect(submitRes.body.isQuizCompleted).toBe(false);
        expect(submitRes.body.nextQuestionNumber).toBe(idx + 2);
        expect(submitRes.body.question.questionText).toBeTruthy();
        expect(new Set(Object.values(submitRes.body.question.options)).size).toBe(4);
      } else {
        expect(submitRes.body.isQuizCompleted).toBe(true);
        expect(submitRes.body.score).toBe(10);
        expect(submitRes.body.certificateEarned).toBe(true);
        expect(submitRes.body.certificateId).toBeTruthy();
      }
    }

    // Verify all 10 generated questions in the session are unique
    const questionTexts = activeSession.questions.map((q) => q.questionText);
    expect(questionTexts).toHaveLength(10);
    expect(new Set(questionTexts).size).toBe(10);
  });
});
