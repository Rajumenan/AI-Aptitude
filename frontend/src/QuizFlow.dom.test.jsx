import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import Dashboard from './pages/Dashboard';
import QuizScreen from './pages/QuizScreen';
import ResultScreen from './pages/ResultScreen';
import QuestionReview from './pages/QuestionReview';
import PerformanceAnalysis from './pages/PerformanceAnalysis';
import { api } from './services/api';

const makeGeneratedQuestion = (num) => ({
  questionText: `Generated Question #${num}: If x = ${num * 10}, what is x + 5?`,
  options: {
    A: `${num * 10 + 5}`,
    B: `${num * 10 + 10}`,
    C: `${num * 10 + 15}`,
    D: `${num * 10 + 20}`,
  },
  topic: `Topic ${num}`,
});

const renderWithProviders = (initialEntries, routesElement) => {
  localStorage.setItem('access_token', 'test-token');
  localStorage.setItem('refresh_token', 'test-refresh');

  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={initialEntries}>
          {routesElement}
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>
  );
};

describe('Question Generation & Full Quiz DOM Flow', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(window, 'confirm').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('starts a quiz from Dashboard, generates Q1..Q10 in DOM, submits all 10, and renders ResultScreen', async () => {
    let submittedIndices = [];

    vi.spyOn(api, 'get').mockImplementation(async (endpoint) => {
      if (endpoint === '/api/profile/me') {
        return {
          success: true,
          profile: { id: 'u1', username: 'Alice', email: 'alice@test.com' },
          stats: {
            totalQuizzes: 1,
            averageScore: 7,
            averageAccuracy: 70,
            certificatesCount: 1,
            tokens: 177,
            currentStreak: 2,
          },
        };
      }
      if (endpoint === '/api/quiz/session-state') {
        return { success: true, hasActiveSession: false };
      }
      if (endpoint === '/api/results/details/sess-101') {
        return {
          success: true,
          scorecard: {
            level: 'Basic',
            score: 9,
            percentage: 90,
            performanceRating: 'Excellent',
            correctAnswers: 9,
            incorrectAnswers: 1,
            timeTaken: 75,
          },
          certificateEarned: true,
          analysis: {
            difficultyAnalysis: 'Strong analytical accuracy.',
            strongTopics: ['Percentages', 'Ratio'],
            weakTopics: ['Clocks'],
            learningSuggestions: ['Practice clock angle problems'],
            recommendedNextLevel: 'Intermediate',
          },
          review: [
            {
              questionText: makeGeneratedQuestion(1).questionText,
              options: makeGeneratedQuestion(1).options,
              userAnswer: 'A',
              correctAnswer: 'A',
              isCorrect: true,
              explanation: 'Because 10 + 5 = 15.',
              topic: 'Topic 1',
            },
          ],
        };
      }
      return { success: true };
    });

    vi.spyOn(api, 'post').mockImplementation(async (endpoint, body) => {
      if (endpoint === '/api/quiz/start') {
        expect(body).toEqual({ level: 'Basic' });
        return {
          success: true,
          sessionId: 'sess-101',
          level: 'Basic',
          currentQuestionNumber: 1,
          question: makeGeneratedQuestion(1),
        };
      }

      if (endpoint === '/api/quiz/submit-answer') {
        submittedIndices.push(body.questionIndex);
        const nextNum = body.questionIndex + 2;
        if (nextNum <= 10) {
          return {
            success: true,
            isCorrect: true,
            correctOption: 'A',
            isQuizCompleted: false,
            score: nextNum - 1,
            nextQuestionNumber: nextNum,
            question: makeGeneratedQuestion(nextNum),
          };
        }
        return {
          success: true,
          isCorrect: true,
          correctOption: 'A',
          isQuizCompleted: true,
          score: 9,
          sessionId: 'sess-101',
          certificateEarned: true,
          streakInfo: { totalTokens: 102 },
        };
      }
      return { success: true };
    });

    renderWithProviders(
      ['/dashboard'],
      <Routes>
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/quiz/:sessionId" element={<QuizScreen />} />
        <Route path="/results/:sessionId" element={<ResultScreen />} />
      </Routes>
    );

    // Wait for Dashboard levels to render in DOM
    await waitFor(() => {
      expect(screen.getByText('Choose Quiz Level')).toBeInTheDocument();
    });

    expect(screen.getByText('Basic')).toBeInTheDocument();
    expect(screen.getByText('Intermediate')).toBeInTheDocument();
    expect(screen.getByText('Advance')).toBeInTheDocument();
    expect(screen.getByText('Company Related')).toBeInTheDocument();
    expect(screen.getByText('Government Exams')).toBeInTheDocument();

    // Click Basic level to generate Q1
    fireEvent.click(screen.getByText('Basic'));

    // Verify Q1 renders in QuizScreen DOM
    await waitFor(() => {
      expect(screen.getByText('Question 1 of 10')).toBeInTheDocument();
    });
    expect(screen.getByText('Basic CHALLENGE')).toBeInTheDocument();
    expect(screen.getByText(makeGeneratedQuestion(1).questionText)).toBeInTheDocument();

    // Loop through all 10 questions in the DOM
    for (let qNum = 1; qNum <= 10; qNum++) {
      const qData = makeGeneratedQuestion(qNum);
      expect(screen.getByText(`Question ${qNum} of 10`)).toBeInTheDocument();
      expect(screen.getByText(qData.questionText)).toBeInTheDocument();

      // Verify Submit Answer is disabled before selecting an option
      const submitBtn = screen.getByRole('button', { name: /submit answer/i });
      expect(submitBtn).toBeDisabled();

      // Verify all 4 options render in DOM and click option A
      expect(screen.getAllByText(qData.options.B).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText(qData.options.C).length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText(qData.options.D).length).toBeGreaterThanOrEqual(1);

      fireEvent.click(screen.getByText(qData.options.A));
      expect(submitBtn).toBeEnabled();

      fireEvent.click(submitBtn);

      if (qNum < 10) {
        await waitFor(() => {
          expect(screen.getByText(`Question ${qNum + 1} of 10`)).toBeInTheDocument();
        });
      }
    }

    expect(submittedIndices).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    // Verify ResultScreen renders in DOM after Q10 completion
    await waitFor(() => {
      expect(screen.getByText(/Quiz Complete!/i)).toBeInTheDocument();
    });
    expect(screen.getByText('90% Accuracy')).toBeInTheDocument();
    expect(screen.getByText(/Certificate Unlocked!/i)).toBeInTheDocument();
  });

  it('fetches current generated question from API when QuizScreen mounts without location state', async () => {
    const q3 = makeGeneratedQuestion(3);

    vi.spyOn(api, 'get').mockImplementation(async (endpoint) => {
      if (endpoint === '/api/profile/me') {
        return {
          success: true,
          profile: { id: 'u1', username: 'Alice' },
          stats: { tokens: 88 },
        };
      }
      if (endpoint === '/api/quiz/current-question') {
        return {
          success: true,
          sessionId: 'sess-resume',
          level: 'Intermediate',
          currentQuestionNumber: 3,
          question: q3,
        };
      }
      return { success: true };
    });

    renderWithProviders(
      ['/quiz/sess-resume'],
      <Routes>
        <Route path="/quiz/:sessionId" element={<QuizScreen />} />
      </Routes>
    );

    await waitFor(() => {
      expect(screen.getByText('Question 3 of 10')).toBeInTheDocument();
    });
    expect(screen.getByText(q3.questionText)).toBeInTheDocument();
    expect(screen.getByText(q3.options.A)).toBeInTheDocument();
    expect(screen.getByTitle('Daily Reward Tokens available for hints')).toHaveTextContent('88');
  });

  it('requests an AI hint, renders Hint Modal in DOM, and deducts tokens', async () => {
    const q1 = makeGeneratedQuestion(1);

    vi.spyOn(api, 'get').mockResolvedValue({
      success: true,
      profile: { id: 'u1', username: 'Alice' },
      stats: { tokens: 100 },
    });

    vi.spyOn(api, 'post').mockImplementation(async (endpoint, body) => {
      if (endpoint === '/api/quiz/hint') {
        expect(body).toEqual({ hintNumber: 1 });
        return {
          success: true,
          hintNumber: 1,
          hint: 'Add 5 to the value of x to find the answer.',
          tokensSpent: 30,
          remainingTokens: 70,
        };
      }
      return { success: true };
    });

    renderWithProviders(
      [{ pathname: '/quiz/sess-hint', state: { level: 'Basic', firstQuestion: q1 } }],
      <Routes>
        <Route path="/quiz/:sessionId" element={<QuizScreen />} />
      </Routes>
    );

    await waitFor(() => {
      expect(screen.getByText('100')).toBeInTheDocument();
    });

    const hintBtn = screen.getByRole('button', { name: /Get Hint #1/i });
    fireEvent.click(hintBtn);

    await waitFor(() => {
      expect(screen.getByText('Question Hints')).toBeInTheDocument();
      expect(screen.getByText('Add 5 to the value of x to find the answer.')).toBeInTheDocument();
    });

    // Token balance updated in DOM
    expect(screen.getAllByText(/70/).length).toBeGreaterThan(0);

    // Close modal and verify unlocked hint button appears
    fireEvent.click(screen.getByRole('button', { name: /Got It/i }));
    expect(screen.queryByText('Question Hints')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /View Unlocked Hints \(1\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Get Hint #2/i })).toBeInTheDocument();
  });

  it('auto-submits null and generates next question when 60s timer expires in DOM', async () => {
    vi.useFakeTimers();
    const q1 = makeGeneratedQuestion(1);
    const q2 = makeGeneratedQuestion(2);

    vi.spyOn(api, 'get').mockResolvedValue({
      success: true,
      profile: { id: 'u1', username: 'Alice' },
      stats: { tokens: 40 },
    });

    const postMock = vi.spyOn(api, 'post').mockResolvedValue({
      success: true,
      isCorrect: false,
      correctOption: 'A',
      isQuizCompleted: false,
      score: 0,
      nextQuestionNumber: 2,
      question: q2,
    });

    renderWithProviders(
      [{ pathname: '/quiz/sess-timer', state: { level: 'Advance', firstQuestion: q1 } }],
      <Routes>
        <Route path="/quiz/:sessionId" element={<QuizScreen />} />
      </Routes>
    );

    expect(screen.getByText('60s')).toBeInTheDocument();

    // Advance 60 seconds
    await act(async () => {
      vi.advanceTimersByTime(60000);
    });

    // Flush microtasks for async handleSubmitAnswer
    await act(async () => {
      await Promise.resolve();
    });

    expect(postMock).toHaveBeenCalledWith('/api/quiz/submit-answer', {
      answer: null,
      questionIndex: 0,
    });
    expect(screen.getByText('Question 2 of 10')).toBeInTheDocument();
    expect(screen.getByText(q2.questionText)).toBeInTheDocument();
  });

  it('renders QuestionReview DOM view accurately', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (endpoint) => {
      if (endpoint === '/api/profile/me') {
        return { success: true, profile: { id: 'u1', username: 'Alice' }, stats: { tokens: 10 } };
      }
      if (endpoint === '/api/results/details/sess-rev') {
        return {
          success: true,
          review: [
            {
              questionText: 'What is 10% of 50?',
              options: { A: '5', B: '10', C: '15', D: '20' },
              userAnswer: 'A',
              correctAnswer: 'A',
              isCorrect: true,
              explanation: '10% of 50 equals 5.',
              topic: 'Percentages',
            },
            {
              questionText: 'What is 2 + 2?',
              options: { A: '3', B: '4', C: '5', D: '6' },
              userAnswer: 'A',
              correctAnswer: 'B',
              isCorrect: false,
              explanation: '2 + 2 equals 4.',
              topic: 'Arithmetic',
            },
          ],
        };
      }
      return { success: true };
    });

    renderWithProviders(
      ['/review/sess-rev'],
      <Routes>
        <Route path="/review/:sessionId" element={<QuestionReview />} />
      </Routes>
    );

    await waitFor(() => {
      expect(screen.getByText(/Question Review/i)).toBeInTheDocument();
    });
    expect(screen.getByText('10% of 50 equals 5.')).toBeInTheDocument();

    // Expand Question 2 in DOM
    fireEvent.click(screen.getByText('QUESTION 2'));
    expect(screen.getByText('2 + 2 equals 4.')).toBeInTheDocument();
  });

  it('renders PerformanceAnalysis DOM view accurately', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (endpoint) => {
      if (endpoint === '/api/profile/me') {
        return { success: true, profile: { id: 'u1', username: 'Alice' }, stats: { tokens: 10 } };
      }
      if (endpoint === '/api/results/details/sess-rev') {
        return {
          success: true,
          analysis: {
            difficultyAnalysis: 'Great speed with minor arithmetic slips.',
            strongTopics: ['Percentages'],
            weakTopics: ['Arithmetic'],
            learningSuggestions: ['Double-check simple addition'],
            recommendedNextLevel: 'Intermediate',
          },
        };
      }
      return { success: true };
    });

    renderWithProviders(
      ['/analysis/sess-rev'],
      <Routes>
        <Route path="/analysis/:sessionId" element={<PerformanceAnalysis />} />
      </Routes>
    );

    await waitFor(() => {
      expect(screen.getByText(/AI Performance Analysis/i)).toBeInTheDocument();
    });
    expect(screen.getByText('Great speed with minor arithmetic slips.')).toBeInTheDocument();
    expect(screen.getByText('Percentages')).toBeInTheDocument();
    expect(screen.getByText('Arithmetic')).toBeInTheDocument();
    expect(screen.getByText('Practice Intermediate Level')).toBeInTheDocument();
  });
});
