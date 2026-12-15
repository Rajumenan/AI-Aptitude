import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import App from './App';
import { api } from './services/api';

describe('App Routing & Authentication DOM Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.pushState({}, '', '/');
    vi.spyOn(api, 'get').mockResolvedValue({ success: true, clientId: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders Splash page DOM and navigates to Login when Get Started is clicked', async () => {
    render(<App />);

    expect(screen.getByText('AI Aptitude Quiz Platform')).toBeInTheDocument();
    expect(screen.getByText('5 adaptive difficulty levels')).toBeInTheDocument();
    expect(screen.getByText('Step-by-step cognitive explanations')).toBeInTheDocument();
    expect(screen.getByText('AI strengths & weaknesses analysis')).toBeInTheDocument();

    const getStartedBtn = screen.getByRole('button', { name: /get started/i });
    expect(getStartedBtn).toBeInTheDocument();
    fireEvent.click(getStartedBtn);

    await waitFor(() => {
      expect(screen.getByText('Welcome Back')).toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText('e.g. name@domain.com')).toBeInTheDocument();
  });

  it('redirects unauthenticated user from /dashboard to /login', async () => {
    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('Welcome Back')).toBeInTheDocument();
    });
  });

  it('hydrates authenticated session and renders Dashboard & Navbar in DOM', async () => {
    localStorage.setItem('access_token', 'fake-access-token');
    localStorage.setItem('refresh_token', 'fake-refresh-token');

    vi.spyOn(api, 'get').mockImplementation(async (endpoint) => {
      if (endpoint === '/api/profile/me') {
        return {
          success: true,
          profile: { id: 'u1', username: 'DomTester', email: 'dom@test.com' },
          stats: {
            totalQuizzes: 4,
            averageScore: 8.5,
            averageAccuracy: 85,
            certificatesCount: 2,
            tokens: 90,
            currentStreak: 3,
          },
        };
      }
      if (endpoint === '/api/quiz/session-state') {
        return { success: true, hasActiveSession: false };
      }
      return { success: true };
    });

    window.history.pushState({}, '', '/dashboard');
    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/DomTester/)).toBeInTheDocument();
    });

    expect(screen.getByText('AI Quiz Platform')).toBeInTheDocument();
    expect(screen.getByText('Choose Quiz Level')).toBeInTheDocument();
    expect(screen.getByText('3 Day Streak')).toBeInTheDocument();
    expect(screen.getByText('90 Tokens')).toBeInTheDocument();
  });
});
